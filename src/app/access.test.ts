import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { VIEW_COOKIE } from "@/auth/server";
import { createSessionToken, SESSION_COOKIE, type SessionSubject } from "@/auth/session";
import { loadPlayerPage, type Account } from "@/auth/viewer";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { helperKeyHash, newHelperKey } from "@/tracking/helper-auth";
import { prepareRun, readChunk, type TrackingSource } from "@/tracking/import";
import { makeAccount, sessionToken } from "@/test/accounts";

/**
 * Every API route and every page, called as a signed-out visitor, an account not on the team, a player,
 * a coach and an admin. New routes and pages are picked up automatically, so one that forgets its access check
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
const HELPER_TOKEN = "helper-token-helper-token-helper-token-0123";

/**
 * Routes anyone may call: making an account, signing in and out, password reset links and confirming an
 * email (each opened by its emailed link), and the development mock mailbox (404 outside development).
 */
const PUBLIC_ROUTES = new Set(["auth/sign-up", "auth/sign-in", "auth/dev", "auth/sign-out", "auth/forgot-password", "auth/reset-password", "auth/verify-email", "auth/dev/mail"]);
/** Routes any signed-in account may call, on the team or not: joining it, changing your password and email. */
const ACCOUNT_ROUTES = new Set(["auth/join", "account/password", "account/email"]);
const PUBLIC_PAGES = new Set(["sign-in", "join/[code]", "forgot-password", "reset-password", "verify-email"]);
/** Pages any signed-in account sees, on the team or not. */
const ACCOUNT_PAGES = new Set(["waiting", "account"]);
/** Reads a player may make for their own clips; for anything else (here a random id) they get 404. */
const PLAYER_READS = new Set(["GET clips/[id]/strokes", "GET clips/[id]/follow"]);
/**
 * What a coach who is not an admin uses of tracking: the names on the video, the map, the stats and the
 * throws. Every other tracking route, the helper keys and choosing admins, is an admin's (403 for a coach).
 */
const COACH_TRACKING = new Set([
  "GET films/[id]/tracking/frames",
  "GET films/[id]/tracking/field",
  "GET films/[id]/tracking/field/map",
  "GET films/[id]/tracking/field/mappings",
  "GET films/[id]/tracking/field/metrics",
  "GET films/[id]/tracking/stats-so-far",
  "GET films/[id]/tracking/analytics",
  "GET films/[id]/tracking/throws",
  "POST films/[id]/tracking/throws",
]);
const ADMIN_ROUTES = new Set(["team/accounts/[id]/admin", "team/helper-keys", "team/helper-keys/[id]", "auth/view"]);
/** Routes a coach reads but only an admin changes. */
const ADMIN_WRITES = new Set(["PUT films/[id]/goals", "DELETE films/[id]/goals"]);
const adminOnly = (method: string, path: string) => ADMIN_ROUTES.has(path) || ADMIN_WRITES.has(`${method} ${path}`) || (path.includes("/tracking") && !COACH_TRACKING.has(`${method} ${path}`));
/** The tracking helper's routes: not session routes at all, opened by `TRACKER_HELPER_TOKEN` and nothing else. */
const HELPER_PREFIX = "tracker-helper/";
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
let joel: { id: string; slug: string };
let rory: { id: string; slug: string };
/** A coach who is an admin: everything a coach does, plus tracking and choosing admins. */
let coach: Account;
/** A coach who is not an admin. */
let plainCoach: Account;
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

async function callRoute(file: string, method: string, params: string[], headers: Record<string, string> = {}): Promise<Response> {
  const mod = await routeModules[file]!();
  const handler = mod[method] as Handler;
  const req = new Request("http://localhost/api/x", {
    method,
    headers: { "Content-Type": "application/json", ...headers },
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
  joel = (await repo.getPlayerBySlug("joel"))!;
  rory = (await repo.getPlayerBySlug("rory"))!;
  coach = await makeAccount(repo, "coach", "admin");
  plainCoach = await makeAccount(repo, "plain-coach", "coach");
  joshAccount = await makeAccount(repo, "joel", "player", joel.id);
  stranger = await makeAccount(repo, "stranger", null);
  newcomer = await makeAccount(repo, "newcomer", "player");
  // Load every route and page once here, so the first test of each block does not pay for compiling them
  // all inside its own 5 s limit (it timed out on a busy CI runner).
  await Promise.all([...Object.values(routeModules), ...Object.values(pageModules)].map((load) => load()));
}, 60_000);

afterAll(async () => {
  await handle.close();
});

beforeEach(() => {
  vi.stubEnv("AUTH_SECRET", SECRET);
  vi.stubEnv("TRACKING_ENABLED", "true");
  vi.stubEnv("TRACKER_HELPER_TOKEN", HELPER_TOKEN);
  return () => vi.unstubAllEnvs();
});

const isHelper = (path: string) => path.startsWith(HELPER_PREFIX);
const helperRoutes = () => routes.filter((r) => isHelper(r.path));
const guarded = () => routes.filter((r) => !PUBLIC_ROUTES.has(r.path) && !isHelper(r.path));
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
    for (const who of [stranger, newcomer, joshAccount, plainCoach, coach]) {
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

  it("refuse a coach who is not an admin the admin's routes (403), and let them through the rest", async () => {
    signIn(plainCoach);
    for (const r of guarded()) {
      const mod = await routeModules[r.file]!();
      for (const method of METHODS.filter((m) => m in mod)) {
        const res = await callRoute(r.file, method, r.params);
        if (adminOnly(method, r.path)) expect(res.status, `${method} /api/${r.path}`).toBe(403);
        else expect([401, 403], `${method} /api/${r.path}`).not.toContain(res.status);
      }
    }
  });

  it("let an admin looking at the coach's view do only what a coach does", async () => {
    signIn(coach);
    state.jar.set(VIEW_COOKIE, "coach");
    const writes = [...ADMIN_WRITES].map((w) => w.split(" ")[1]);
    for (const r of guarded().filter((x) => isTracking(x.path) || ADMIN_ROUTES.has(x.path) || writes.includes(x.path))) {
      const mod = await routeModules[r.file]!();
      for (const method of METHODS.filter((m) => m in mod)) {
        const res = await callRoute(r.file, method, r.params);
        // The way back to the admin view stays open.
        if (r.path === "auth/view") expect(res.status).not.toBe(403);
        else if (adminOnly(method, r.path)) expect(res.status, `${method} /api/${r.path}`).toBe(403);
      }
    }
  });

  it("let the admin through the access check", async () => {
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

describe("the tracking helper's routes", () => {
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const everyCall = async (call: (r: (typeof routes)[number], method: string) => Promise<void>) => {
    for (const r of helperRoutes()) {
      const mod = await routeModules[r.file]!();
      for (const method of METHODS.filter((m) => m in mod)) await call(r, method);
    }
  };

  it("finds them", () => {
    expect(helperRoutes().map((r) => r.path).sort()).toEqual([
      "tracker-helper/claim",
      "tracker-helper/requests/[id]/fail",
      "tracker-helper/requests/[id]/field",
      "tracker-helper/requests/[id]/progress",
      "tracker-helper/requests/[id]/upload",
      "tracker-helper/requests/[id]/upload/[uploadId]",
      "tracker-helper/requests/[id]/upload/[uploadId]/chunks/[index]",
    ]);
  });

  it("refuse a call without the token, or with a wrong one (401)", async () => {
    signIn(null);
    const wrong = [{}, bearer("wrong"), bearer(HELPER_TOKEN.slice(1)), bearer(`${HELPER_TOKEN}x`), bearer(""), { Authorization: HELPER_TOKEN }, { Authorization: `Basic ${HELPER_TOKEN}` }];
    await everyCall(async (r, method) => {
      for (const headers of wrong) {
        expect((await callRoute(r.file, method, r.params, headers)).status, `${method} /api/${r.path} ${JSON.stringify(headers)}`).toBe(401);
      }
    });
  });

  it("are not opened by a session, not even the coach's", async () => {
    for (const who of [coach, joshAccount, stranger]) {
      signIn(who);
      await everyCall(async (r, method) => {
        expect((await callRoute(r.file, method, r.params)).status, `${who.username}: ${method} /api/${r.path}`).toBe(401);
      });
    }
  });

  it("answer 404 while the helper or tracking is off, even with the right token", async () => {
    signIn(null);
    for (const env of [{ TRACKER_HELPER_TOKEN: "" }, { TRACKER_HELPER_TOKEN: "too-short" }, { TRACKING_ENABLED: "" }]) {
      for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
      await everyCall(async (r, method) => {
        expect((await callRoute(r.file, method, r.params, bearer(HELPER_TOKEN))).status, `${JSON.stringify(env)}: ${method} /api/${r.path}`).toBe(404);
      });
      vi.stubEnv("TRACKER_HELPER_TOKEN", HELPER_TOKEN);
      vi.stubEnv("TRACKING_ENABLED", "true");
    }
  });

  it("let the right token through the access check", async () => {
    signIn(null);
    await everyCall(async (r, method) => {
      const status = (await callRoute(r.file, method, r.params, bearer(HELPER_TOKEN))).status;
      expect([401, 403, 404], `${method} /api/${r.path}`).not.toContain(status);
    });
  });

  it("let a helper key from the Team page through, until an admin removes it", async () => {
    signIn(null);
    const key = newHelperKey();
    const [made] = (await repo.addHelperKey("Laptop", helperKeyHash(key))).slice(-1);
    try {
      await everyCall(async (r, method) => {
        const status = (await callRoute(r.file, method, r.params, bearer(key))).status;
        expect([401, 403, 404], `${method} /api/${r.path}`).not.toContain(status);
      });
      expect((await repo.listHelperKeys()).find((k) => k.id === made!.id)?.lastSeenAt).not.toBeNull();
      // A key opens no other route.
      for (const r of guarded()) {
        const mod = await routeModules[r.file]!();
        for (const method of METHODS.filter((m) => m in mod)) {
          expect((await callRoute(r.file, method, r.params, bearer(key))).status, `${method} /api/${r.path}`).toBe(401);
        }
      }
    } finally {
      await repo.deleteHelperKey(made!.id);
    }
    await everyCall(async (r, method) => {
      expect((await callRoute(r.file, method, r.params, bearer(key))).status, `${method} /api/${r.path}`).toBe(401);
    });
    // The stored hash is not a key.
    expect((await callRoute(helperRoutes()[0]!.file, "POST", [], bearer(helperKeyHash(key)))).status).toBe(401);
  });

  it("the token opens no other route", async () => {
    signIn(null);
    for (const r of guarded()) {
      const mod = await routeModules[r.file]!();
      for (const method of METHODS.filter((m) => m in mod)) {
        expect((await callRoute(r.file, method, r.params, bearer(HELPER_TOKEN))).status, `${method} /api/${r.path}`).toBe(401);
      }
    }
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
    expect(await callPage("./join/[code]/page.tsx", { code: "ABCDEFGHJKMN" })).toBe(`redirect /players/${joel.slug}`);
    signIn(stranger);
    expect(await callPage("./sign-in/page.tsx", {})).toBe("redirect /waiting");
    expect(await callPage("./join/[code]/page.tsx", { code: "ABCDEFGHJKMN" })).toBe("rendered");
  });

  it("finds the pages", () => {
    expect(pages.map((p) => p.path).sort()).toEqual(["", "account", "films/[id]", "forgot-password", "join/[code]", "players", "players/[slug]", "players/[slug]/print", "reset-password", "roster", "sign-in", "verify-email", "waiting"]);
  });

  it("send a signed-out visitor to sign in, and back afterwards", async () => {
    signIn(null);
    for (const p of pages.filter((x) => !PUBLIC_PAGES.has(x.path))) {
      const outcome = await callPage(p.file, paramsFor(p.params, "joel"));
      expect(outcome, p.path).toMatch(/^redirect \/sign-in\?next=%2F/);
    }
  });

  it("show an account not on the team, or not linked to a name, only the waiting and account pages", async () => {
    for (const who of [stranger, newcomer]) {
      signIn(who);
      for (const p of teamPages()) {
        expect(await callPage(p.file, paramsFor(p.params, joel.slug)), `${who.username}: ${p.path}`).toBe("redirect /waiting");
      }
      expect(await callPage("./waiting/page.tsx", {})).toBe("rendered");
      expect(await callPage("./account/page.tsx", {})).toBe("rendered");
    }
  });

  it("show a player only their own page", async () => {
    signIn(joshAccount);
    for (const p of teamPages()) {
      const outcome = await callPage(p.file, paramsFor(p.params, rory.slug));
      expect(outcome, p.path).toBe(p.path.startsWith("players/[slug]") ? "404" : `redirect /players/${joel.slug}`);
    }
    expect(await callPage("./players/[slug]/page.tsx", { slug: joel.slug })).toBe("rendered");
    expect(await callPage("./players/[slug]/print/page.tsx", { slug: joel.slug })).toBe("rendered");
    expect(await callPage("./waiting/page.tsx", {})).toBe(`redirect /players/${joel.slug}`);
    expect(await callPage("./account/page.tsx", {})).toBe("rendered");
  });

  it("show a coach and an admin every page", async () => {
    signIn(plainCoach);
    for (const p of teamPages().filter((x) => x.path !== "films/[id]")) {
      expect(await callPage(p.file, paramsFor(p.params, rory.slug)), p.path).not.toMatch(/^redirect|404/);
    }
    signIn(coach);
    for (const p of teamPages().filter((x) => x.path !== "films/[id]")) {
      expect(await callPage(p.file, paramsFor(p.params, rory.slug)), p.path).not.toMatch(/^redirect|404/);
    }
    const film = await repo.createFilm({ title: "Pool play", youtubeId: "aaaaaaaaaaa", filmedOn: "2026-10-01" });
    expect(await callPage("./films/[id]/page.tsx", { id: film.id })).toBe("rendered");
  });
});

describe("a player's follow view (GET /api/clips/[id]/follow)", () => {
  const FIXTURE = new URL("../../tracker/tests/fixtures/schema/real-run/", import.meta.url);
  let clipId: string;
  let pendingId: string;
  let ryanOnlyId: string;
  let others: { trackId: number; box: number[] }[];
  let runId: string;
  let myTrackId: number;

  const call = (id: string) => {
    const handler = routeModules["./api/clips/[id]/follow/route.ts"]!;
    return handler().then((mod) =>
      (mod.GET as Handler)(new Request("http://localhost/api/clips/x/follow"), { params: Promise.resolve({ id }) }),
    );
  };

  beforeAll(async () => {
    const header = JSON.parse(readFileSync(new URL("header.json", FIXTURE), "utf8"));
    header.chunks.items = header.chunks.items.slice(0, 1);
    const chunk = readFileSync(new URL("0000.json.gz", FIXTURE));
    const source: TrackingSource = { header: async () => header, chunk: async () => chunk };
    const prepared = await prepareRun(source);
    const film = await repo.createFilm({ title: "Follow film", youtubeId: "bbbbbbbbbbb", filmedOn: "2026-10-02" });
    const run = await repo.saveTrackingRun(film.id, prepared);
    const frames = readChunk(prepared.chunks[0]!.data);
    const first = frames[0]!;
    const [mine, theirs] = [first.dets[0]!, first.dets[1]!];
    runId = run.id;
    myTrackId = mine.track_id;
    const offset = run.youtubeOffsetSec;
    await repo.setTrackLabel(run.id, mine.track_id, { startT: 0, endT: 1e6 }, joel.id);
    await repo.setTrackLabel(run.id, theirs.track_id, { startT: 0, endT: 1e6 }, rory.id);
    const from = first.t + offset;
    clipId = (await repo.createClip(film.id, { startSec: from, endSec: from + 2, tag: "coaching", playerIds: [joel.id, rory.id], coachNote: "secret note" })).id;
    pendingId = (await repo.createClip(film.id, { startSec: from, endSec: from + 2, tag: "coaching", playerIds: [joel.id], status: "pending" })).id;
    // Rory is named too, but joel is not in this clip.
    ryanOnlyId = (await repo.createClip(film.id, { startSec: from, endSec: from + 2, tag: "coaching", playerIds: [rory.id] })).id;
    others = first.dets.filter((d) => d.track_id !== mine.track_id).map((d) => ({ trackId: d.track_id, box: d.box }));
  }, 60_000);

  it("refuses a signed-out visitor (401) and an account not on the team (403)", async () => {
    signIn(null);
    expect((await call(clipId)).status).toBe(401);
    for (const who of [stranger, newcomer]) {
      signIn(who);
      expect((await call(clipId)).status, who.username).toBe(403);
    }
  });

  it("sends the player only their own boxes, with nothing else", async () => {
    signIn(joshAccount);
    const res = await call(clipId);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body)).toEqual(["path"]);
    expect(body.path.length).toBeGreaterThan(5);
    for (const p of body.path) expect(Object.keys(p)).toEqual(["t", "box"]);
    const text = JSON.stringify(body);
    for (const other of others) expect(text).not.toContain(JSON.stringify(other.box.map((v) => Math.round(v * 10000) / 10000)));
    expect(text).not.toContain("secret note");
    expect(text).not.toContain(rory.id);
    expect(text).not.toContain("trackId");
    expect(text).not.toContain("track_id");
  });

  it("stops sending a track the coach marked as not a player, and sends it again once restored", async () => {
    await repo.setTrackHidden(runId, myTrackId, true);
    signIn(joshAccount);
    expect((await call(clipId)).status).toBe(404);
    const asJosh = { role: "player" as const, accountId: null, username: "joel", player: (await repo.getPlayer(joel.id))! };
    expect((await loadPlayerPage(asJosh, "joel", repo, { tracking: true }))!.followClipIds).toEqual([]);
    await repo.setTrackHidden(runId, myTrackId, false);
    expect((await call(clipId)).status).toBe(200);
  });

  it("answers 404 to another player, for a clip they are not in, a pending clip, tracking off, and the coach", async () => {
    signIn(joshAccount);
    expect((await call(ryanOnlyId)).status).toBe(404);
    expect((await call(pendingId)).status).toBe(404);
    expect((await call(randomUUID())).status).toBe(404);
    vi.stubEnv("TRACKING_ENABLED", "");
    expect((await call(clipId)).status).toBe(404);
    vi.stubEnv("TRACKING_ENABLED", "true");
    const ryanAccount = await makeAccount(repo, "rory", "player", rory.id);
    signIn(ryanAccount);
    expect((await call(ryanOnlyId)).status).toBe(200);
    signIn(coach);
    expect((await call(clipId)).status).toBe(404);
  });

  it("offers Follow me only for accepted clips with the player named, and only while tracking is on", async () => {
    const asJosh = { role: "player" as const, accountId: null, username: "joel", player: (await repo.getPlayer(joel.id))! };
    expect((await loadPlayerPage(asJosh, "joel", repo, { tracking: true }))!.followClipIds).toEqual([clipId]);
    expect((await loadPlayerPage(asJosh, "joel", repo))!.followClipIds).toEqual([]);
  });

  it("gives the coach a player's numbers from the names so far, and the player none", async () => {
    const asCoach = { role: "coach" as const, admin: false, viewingAsCoach: false, accountId: null, username: "coach" };
    const soFar = (await loadPlayerPage(asCoach, "joel", repo, { tracking: true }))!.soFar!;
    expect(soFar).toHaveLength(1);
    expect(soFar[0]!.clips).toBeGreaterThan(0);
    expect(soFar[0]!.namedPct).toBeGreaterThan(0);
    const asJoel = { role: "player" as const, accountId: null, username: "joel", player: (await repo.getPlayer(joel.id))! };
    expect(JSON.stringify(await loadPlayerPage(asJoel, "joel", repo, { tracking: true }))).not.toContain("namedPct");
  });
});
