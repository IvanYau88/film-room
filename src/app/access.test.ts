import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionToken, SESSION_COOKIE, type SessionSubject } from "@/auth/session";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";

/**
 * Every API route and every page, called as a signed-out visitor, a player and the coach. New routes and
 * pages are picked up automatically, so one that forgets its access check fails here.
 */

const state = vi.hoisted(() => ({ jar: new Map<string, string>(), repo: null as Promise<unknown> | null }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (state.jar.has(name) ? { name, value: state.jar.get(name)! } : undefined),
    set: (name: string, value: string) => void state.jar.set(name, value),
    delete: (name: string) => void state.jar.delete(name),
  }),
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.9" }),
}));
vi.mock("@/db", () => ({ getRepo: () => state.repo }));

const SECRET = "test-secret-test-secret-test-secret-0123";
const COACH = "coach@example.com";
const JOSH = "josh@example.com";

/** Routes anyone may call: signing in and out. */
const PUBLIC_ROUTES = new Set(["auth/code", "auth/verify", "auth/dev", "auth/sign-out"]);
const PUBLIC_PAGES = new Set(["sign-in"]);
/** Reads a player may make for their own clips; for anything else (here a random id) they get 404. */
const PLAYER_READS = new Set(["GET clips/[id]/strokes"]);
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Page = (props: { params: Promise<Record<string, string>>; searchParams: Promise<Record<string, string>> }) => Promise<unknown>;

const routeModules = import.meta.glob<Record<string, unknown>>("./api/**/route.ts");
const pageModules = import.meta.glob<{ default: Page }>("./**/page.tsx");

/** "./api/films/[id]/tracking/route.ts" -> { path: "films/[id]/tracking", params: ["id"] } */
function describePath(file: string, prefix: RegExp, suffix: RegExp) {
  const path = file.replace(prefix, "").replace(suffix, "");
  return { path, params: [...path.matchAll(/\[(\w+)\]/g)].map((m) => m[1]!) };
}

const routes = Object.keys(routeModules).map((file) => ({ file, ...describePath(file, /^\.\/api\//, /\/route\.ts$/) }));
const pages = Object.keys(pageModules).map((file) => ({ file, ...describePath(file, /^\.\/?/, /\/?page\.tsx$/) }));

let handle: DbHandle;
let repo: Repo;
let josh: { id: string; slug: string };
let ryan: { id: string; slug: string };

function signIn(subject: SessionSubject | null) {
  state.jar.clear();
  if (subject) state.jar.set(SESSION_COOKIE, createSessionToken(subject, SECRET));
}

async function callRoute(file: string, method: string, params: string[]): Promise<Response> {
  const mod = await routeModules[file]!();
  const handler = mod[method] as Handler;
  const req = new Request("http://localhost/api/x", {
    method,
    headers: { "Content-Type": "application/json" },
    body: method === "GET" ? undefined : "{}",
  });
  return handler(req, { params: Promise.resolve(Object.fromEntries(params.map((p) => [p, randomUUID()]))) });
}

/** What a page did: rendered, or the redirect / 404 it threw. */
async function callPage(file: string, params: Record<string, string>): Promise<string> {
  const page = (await pageModules[file]!()).default;
  try {
    await page({ params: Promise.resolve(params), searchParams: Promise.resolve({}) });
    return "rendered";
  } catch (error) {
    const digest = (error as { digest?: string }).digest ?? "";
    if (digest.startsWith("NEXT_REDIRECT;")) return `redirect ${digest.split(";")[2]}`;
    if (digest.startsWith("NEXT_HTTP_ERROR_FALLBACK;404")) return "404";
    throw error;
  }
}

beforeAll(async () => {
  handle = await connectPglite();
  await migrateAndSeed(handle);
  repo = createRepo(handle.db);
  state.repo = Promise.resolve(repo);
  josh = (await repo.getPlayerBySlug("josh"))!;
  ryan = (await repo.getPlayerBySlug("ryan"))!;
  await repo.updatePlayer(josh.id, { email: JOSH });
}, 60_000);

afterAll(async () => {
  await handle.close();
});

beforeEach(() => {
  vi.stubEnv("AUTH_SECRET", SECRET);
  vi.stubEnv("COACH_EMAILS", COACH);
  vi.stubEnv("TRACKING_ENABLED", "true");
  vi.stubEnv("SUPABASE_URL", "");
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "");
  return () => vi.unstubAllEnvs();
});

const guarded = () => routes.filter((r) => !PUBLIC_ROUTES.has(r.path));
const isTracking = (path: string) => path.includes("/tracking");

describe("API routes", () => {
  it("finds the routes", () => {
    expect(routes.length).toBeGreaterThan(10);
    expect([...PUBLIC_ROUTES].every((p) => routes.some((r) => r.path === p))).toBe(true);
  });

  it("refuse a signed-out visitor (401)", async () => {
    signIn(null);
    for (const r of guarded()) {
      const mod = await routeModules[r.file]!();
      for (const method of METHODS.filter((m) => m in mod)) {
        const res = await callRoute(r.file, method, r.params);
        expect(res.status, `${method} /api/${r.path}`).toBe(401);
      }
    }
  });

  it("refuse a player: 403, and 404 for tracking so players do not learn it exists", async () => {
    signIn({ kind: "email", email: JOSH });
    for (const r of guarded()) {
      const mod = await routeModules[r.file]!();
      for (const method of METHODS.filter((m) => m in mod)) {
        const res = await callRoute(r.file, method, r.params);
        const notFound = isTracking(r.path) || PLAYER_READS.has(`${method} ${r.path}`);
        expect(res.status, `${method} /api/${r.path}`).toBe(notFound ? 404 : 403);
      }
    }
  });

  it("let the coach through the access check", async () => {
    signIn({ kind: "email", email: COACH });
    for (const r of guarded()) {
      const mod = await routeModules[r.file]!();
      for (const method of METHODS.filter((m) => m in mod)) {
        const res = await callRoute(r.file, method, r.params);
        expect([401, 403], `${method} /api/${r.path}`).not.toContain(res.status);
      }
    }
  });

  it("answer 404 for tracking while it is off, even to the coach", async () => {
    vi.stubEnv("TRACKING_ENABLED", "");
    signIn({ kind: "email", email: COACH });
    for (const r of guarded().filter((x) => isTracking(x.path))) {
      const mod = await routeModules[r.file]!();
      for (const method of METHODS.filter((m) => m in mod)) {
        expect((await callRoute(r.file, method, r.params)).status, `${method} /api/${r.path}`).toBe(404);
      }
    }
  });

  it("ignore a session signed with another secret, or for an email no longer on the team", async () => {
    state.jar.set(SESSION_COOKIE, createSessionToken({ kind: "email", email: COACH }, "another-secret-another-secret-another"));
    expect((await callRoute("./api/players/route.ts", "GET", [])).status).toBe(401);
    signIn({ kind: "email", email: "someone@example.com" });
    expect((await callRoute("./api/players/route.ts", "GET", [])).status).toBe(401);
    vi.stubEnv("COACH_EMAILS", "");
    signIn({ kind: "email", email: COACH });
    expect((await callRoute("./api/players/route.ts", "GET", [])).status).toBe(401);
  });

  it("accept development sessions only while development sign-in is on", async () => {
    signIn({ kind: "dev-coach" });
    expect((await callRoute("./api/players/route.ts", "GET", [])).status).toBe(200);
    vi.stubEnv("SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
    expect((await callRoute("./api/players/route.ts", "GET", [])).status).toBe(401);
    vi.stubEnv("SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "");
    vi.stubEnv("NODE_ENV", "production");
    expect((await callRoute("./api/players/route.ts", "GET", [])).status).toBe(401);
  });
});

describe("pages", () => {
  const paramsFor = (params: string[], slug: string) =>
    Object.fromEntries(params.map((p) => [p, p === "slug" ? slug : randomUUID()]));

  it("show the sign-in page only to someone signed out", async () => {
    signIn(null);
    expect(await callPage("./sign-in/page.tsx", {})).toBe("rendered");
    signIn({ kind: "email", email: JOSH });
    expect(await callPage("./sign-in/page.tsx", {})).toBe("redirect /");
  });

  it("finds the pages", () => {
    expect(pages.map((p) => p.path).sort()).toEqual(["", "films/[id]", "players", "players/[slug]", "roster", "sign-in"]);
  });

  it("send a signed-out visitor to sign in, and back afterwards", async () => {
    signIn(null);
    for (const p of pages.filter((x) => !PUBLIC_PAGES.has(x.path))) {
      const outcome = await callPage(p.file, paramsFor(p.params, "josh"));
      expect(outcome, p.path).toMatch(/^redirect \/sign-in\?next=%2F/);
    }
  });

  it("show a player only their own page", async () => {
    signIn({ kind: "email", email: JOSH });
    for (const p of pages.filter((x) => !PUBLIC_PAGES.has(x.path))) {
      const outcome = await callPage(p.file, paramsFor(p.params, ryan.slug));
      expect(outcome, p.path).toBe(p.path === "players/[slug]" ? "404" : `redirect /players/${josh.slug}`);
    }
    expect(await callPage("./players/[slug]/page.tsx", { slug: josh.slug })).toBe("rendered");
  });

  it("show the coach every page", async () => {
    signIn({ kind: "email", email: COACH });
    for (const p of pages.filter((x) => !PUBLIC_PAGES.has(x.path) && x.path !== "films/[id]")) {
      expect(await callPage(p.file, paramsFor(p.params, ryan.slug)), p.path).not.toMatch(/^redirect|404/);
    }
    const film = await repo.createFilm({ title: "Pool play", youtubeId: "aaaaaaaaaaa", filmedOn: "2026-10-01" });
    expect(await callPage("./films/[id]/page.tsx", { id: film.id })).toBe("rendered");
  });
});
