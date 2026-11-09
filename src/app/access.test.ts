import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionToken, SESSION_COOKIE, type SessionSubject } from "@/auth/session";
import type { Account } from "@/auth/viewer";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { makeAccount, sessionToken } from "@/test/accounts";

/**
 * Every API route and every page, called as a signed-out visitor, an account not on the team, a player
 * and the coach. New routes and pages are picked up automatically, so one that forgets its access check
 * fails here.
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

/** Routes anyone may call: making an account, signing in and out. */
const PUBLIC_ROUTES = new Set(["auth/sign-up", "auth/sign-in", "auth/dev", "auth/sign-out"]);
/** Routes any signed-in account may call, on the team or not: joining it, changing your password. */
const ACCOUNT_ROUTES = new Set(["auth/join", "account/password"]);
const PUBLIC_PAGES = new Set(["sign-in", "join/[code]"]);
/** Pages any signed-in account sees, on the team or not. */
const ACCOUNT_PAGES = new Set(["waiting", "account"]);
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
let coach: Account;
let joshAccount: Account;
/** Signed up without an invite. */
let stranger: Account;
/** Joined with the invite; the coach has not linked a roster name yet. */
let newcomer: Account;

function signIn(who: Account | SessionSubject | null) {
  state.jar.clear();
  if (!who) return;
  state.jar.set(SESSION_COOKIE, "sessionVersion" in who ? sessionToken(who, SECRET) : createSessionToken(who, SECRET));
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
  coach = await makeAccount(repo, "coach", "coach");
  joshAccount = await makeAccount(repo, "josh", "player", josh.id);
  stranger = await makeAccount(repo, "stranger", null);
  newcomer = await makeAccount(repo, "newcomer", "player");
}, 60_000);

afterAll(async () => {
  await handle.close();
});

beforeEach(() => {
  vi.stubEnv("AUTH_SECRET", SECRET);
  vi.stubEnv("TRACKING_ENABLED", "true");
  return () => vi.unstubAllEnvs();
});

const guarded = () => routes.filter((r) => !PUBLIC_ROUTES.has(r.path));
const teamOnly = () => guarded().filter((r) => !ACCOUNT_ROUTES.has(r.path));
const isTracking = (path: string) => path.includes("/tracking");

describe("API routes", () => {
  it("finds the routes", () => {
    expect(routes.length).toBeGreaterThan(10);
    expect([...PUBLIC_ROUTES, ...ACCOUNT_ROUTES].every((p) => routes.some((r) => r.path === p))).toBe(true);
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

  it("refuse an account not on the team, or not yet linked to a name: 403, and 404 for tracking", async () => {
    for (const who of [stranger, newcomer]) {
      signIn(who);
      for (const r of teamOnly()) {
        const mod = await routeModules[r.file]!();
        for (const method of METHODS.filter((m) => m in mod)) {
          const res = await callRoute(r.file, method, r.params);
          expect(res.status, `${who.username}: ${method} /api/${r.path}`).toBe(isTracking(r.path) ? 404 : 403);
        }
      }
    }
  });

  it("let any signed-in account join the team and change its password", async () => {
    for (const who of [stranger, newcomer, joshAccount, coach]) {
      signIn(who);
      for (const r of guarded().filter((x) => ACCOUNT_ROUTES.has(x.path))) {
        const res = await callRoute(r.file, "POST", r.params);
        expect([401, 403], `${who.username}: POST /api/${r.path}`).not.toContain(res.status);
      }
    }
  });

  it("refuse a player: 403, and 404 for tracking so players do not learn it exists", async () => {
    signIn(joshAccount);
    for (const r of teamOnly()) {
      const mod = await routeModules[r.file]!();
      for (const method of METHODS.filter((m) => m in mod)) {
        const res = await callRoute(r.file, method, r.params);
        const notFound = isTracking(r.path) || PLAYER_READS.has(`${method} ${r.path}`);
        expect(res.status, `${method} /api/${r.path}`).toBe(notFound ? 404 : 403);
      }
    }
  });

  it("let the coach through the access check", async () => {
    signIn(coach);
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
    signIn(coach);
    for (const r of guarded().filter((x) => isTracking(x.path))) {
      const mod = await routeModules[r.file]!();
      for (const method of METHODS.filter((m) => m in mod)) {
        expect((await callRoute(r.file, method, r.params)).status, `${method} /api/${r.path}`).toBe(404);
      }
    }
  });

  it("ignore a forged or stale session: another secret, an old session version, an unknown account", async () => {
    const players = () => callRoute("./api/players/route.ts", "GET", []);
    state.jar.set(SESSION_COOKIE, sessionToken(coach, "another-secret-another-secret-another"));
    expect((await players()).status).toBe(401);
    signIn({ kind: "account", accountId: coach.id, version: coach.sessionVersion + 1 });
    expect((await players()).status).toBe(401);
    signIn({ kind: "account", accountId: randomUUID(), version: 1 });
    expect((await players()).status).toBe(401);
    signIn(coach);
    expect((await players()).status).toBe(200);
  });

  it("let nobody in without a usable AUTH_SECRET, and ignore development sessions once it is set", async () => {
    signIn(coach);
    vi.stubEnv("AUTH_SECRET", "too-short");
    expect((await callRoute("./api/players/route.ts", "GET", [])).status).toBe(401);
    vi.stubEnv("AUTH_SECRET", "");
    vi.stubEnv("NODE_ENV", "production");
    expect((await callRoute("./api/players/route.ts", "GET", [])).status).toBe(401);
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("AUTH_SECRET", SECRET);
    signIn({ kind: "dev-coach" });
    expect((await callRoute("./api/players/route.ts", "GET", [])).status).toBe(401);
  });
});

describe("pages", () => {
  const paramsFor = (params: string[], slug: string) =>
    Object.fromEntries(params.map((p) => [p, p === "slug" ? slug : randomUUID()]));

  const teamPages = () => pages.filter((x) => !PUBLIC_PAGES.has(x.path) && !ACCOUNT_PAGES.has(x.path));

  it("show the sign-in and invite pages to someone signed out, and send team members on", async () => {
    signIn(null);
    expect(await callPage("./sign-in/page.tsx", {})).toBe("rendered");
    expect(await callPage("./join/[code]/page.tsx", { code: "ABCDEFGHJKMN" })).toBe("rendered");
    signIn(joshAccount);
    expect(await callPage("./sign-in/page.tsx", {})).toBe("redirect /");
    expect(await callPage("./join/[code]/page.tsx", { code: "ABCDEFGHJKMN" })).toBe(`redirect /players/${josh.slug}`);
    signIn(stranger);
    expect(await callPage("./sign-in/page.tsx", {})).toBe("redirect /waiting");
    expect(await callPage("./join/[code]/page.tsx", { code: "ABCDEFGHJKMN" })).toBe("rendered");
  });

  it("finds the pages", () => {
    expect(pages.map((p) => p.path).sort()).toEqual(["", "account", "films/[id]", "join/[code]", "players", "players/[slug]", "roster", "sign-in", "waiting"]);
  });

  it("send a signed-out visitor to sign in, and back afterwards", async () => {
    signIn(null);
    for (const p of pages.filter((x) => !PUBLIC_PAGES.has(x.path))) {
      const outcome = await callPage(p.file, paramsFor(p.params, "josh"));
      expect(outcome, p.path).toMatch(/^redirect \/sign-in\?next=%2F/);
    }
  });

  it("show an account not on the team, or not linked to a name, only the waiting and account pages", async () => {
    for (const who of [stranger, newcomer]) {
      signIn(who);
      for (const p of teamPages()) {
        expect(await callPage(p.file, paramsFor(p.params, josh.slug)), `${who.username}: ${p.path}`).toBe("redirect /waiting");
      }
      expect(await callPage("./waiting/page.tsx", {})).toBe("rendered");
      expect(await callPage("./account/page.tsx", {})).toBe("rendered");
    }
  });

  it("show a player only their own page", async () => {
    signIn(joshAccount);
    for (const p of teamPages()) {
      const outcome = await callPage(p.file, paramsFor(p.params, ryan.slug));
      expect(outcome, p.path).toBe(p.path === "players/[slug]" ? "404" : `redirect /players/${josh.slug}`);
    }
    expect(await callPage("./players/[slug]/page.tsx", { slug: josh.slug })).toBe("rendered");
    expect(await callPage("./waiting/page.tsx", {})).toBe(`redirect /players/${josh.slug}`);
    expect(await callPage("./account/page.tsx", {})).toBe("rendered");
  });

  it("send someone with a temporary password to choose their own first", async () => {
    const reset = (await repo.setPassword(joshAccount.id, "temp-hash", { temporary: true }))!;
    signIn(reset);
    expect(await callPage("./players/[slug]/page.tsx", { slug: josh.slug })).toBe(`redirect /account?next=%2Fplayers%2F${josh.slug}`);
    expect(await callPage("./account/page.tsx", {})).toBe("rendered");
    joshAccount = (await repo.setPassword(joshAccount.id, "own-hash", { temporary: false }))!;
  });

  it("show the coach every page", async () => {
    signIn(coach);
    for (const p of teamPages().filter((x) => x.path !== "films/[id]")) {
      expect(await callPage(p.file, paramsFor(p.params, ryan.slug)), p.path).not.toMatch(/^redirect|404/);
    }
    const film = await repo.createFilm({ title: "Pool play", youtubeId: "aaaaaaaaaaa", filmedOn: "2026-10-01" });
    expect(await callPage("./films/[id]/page.tsx", { id: film.id })).toBe("rendered");
  });
});
