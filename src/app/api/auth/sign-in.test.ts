import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "@/auth/session";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";

/** The sign-in routes end to end, with Supabase faked at the HTTP boundary. */

const state = vi.hoisted(() => ({ jar: new Map<string, string>(), repo: null as Promise<unknown> | null, ip: "203.0.113.5" }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (state.jar.has(name) ? { name, value: state.jar.get(name)! } : undefined),
    set: (name: string, value: string) => void state.jar.set(name, value),
    delete: (name: string) => void state.jar.delete(name),
  }),
  headers: async () => new Headers({ "x-forwarded-for": `${state.ip}, 10.0.0.1` }),
}));
vi.mock("@/db", () => ({ getRepo: () => state.repo }));

const { POST: sendCode } = await import("./code/route");
const { POST: verify } = await import("./verify/route");
const { POST: devSignIn } = await import("./dev/route");
const { POST: signOut } = await import("./sign-out/route");
const { GET: listPlayers } = await import("../players/route");

let handle: DbHandle;
let repo: Repo;
/** What the fake Supabase accepts as the code for each email. */
const codes = new Map<string, string>();
const supabaseCalls: string[] = [];
/** How many more code checks the fake Supabase fails with a 503 before answering again. */
let verifyOutages = 0;
let testNumber = 0;

const post = (body: unknown) =>
  new Request("http://localhost/api/auth", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

beforeAll(async () => {
  handle = await connectPglite();
  await migrateAndSeed(handle);
  repo = createRepo(handle.db);
  state.repo = Promise.resolve(repo);
  await repo.updatePlayer((await repo.getPlayerBySlug("josh"))!.id, { email: "josh@example.com" });
}, 60_000);

afterAll(async () => {
  await handle.close();
});

beforeEach(() => {
  state.jar.clear();
  state.ip = `203.0.113.${++testNumber}`;
  supabaseCalls.length = 0;
  verifyOutages = 0;
  vi.stubEnv("AUTH_SECRET", "test-secret-test-secret-test-secret-0123");
  vi.stubEnv("COACH_EMAILS", "coach@example.com");
  vi.stubEnv("SUPABASE_URL", "https://abc.supabase.co");
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_k");
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { email?: string; token?: string };
    const path = new URL(url).pathname;
    supabaseCalls.push(path);
    if (path === "/auth/v1/otp") {
      codes.set(body.email!, "123456");
      return Response.json({});
    }
    if (path === "/auth/v1/verify") {
      if (verifyOutages > 0) {
        verifyOutages--;
        return Response.json({ msg: "upstream down" }, { status: 503 });
      }
      return codes.get(body.email!) === body.token
        ? Response.json({ access_token: "at", user: { email: body.email } })
        : Response.json({ error_code: "otp_expired" }, { status: 403 });
    }
    return Response.json({});
  });
  return () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  };
});

describe("email code sign-in", () => {
  it("emails codes only to the team", async () => {
    expect((await sendCode(post({ email: "stranger@example.com" }))).status).toBe(403);
    expect((await sendCode(post({ email: "not an email" }))).status).toBe(400);
    expect(supabaseCalls).toEqual([]);
    expect((await sendCode(post({ email: " Josh@Example.com " }))).status).toBe(200);
    expect(supabaseCalls).toEqual(["/auth/v1/otp"]);
  });

  it("signs a player in with the right code, as that player", async () => {
    await sendCode(post({ email: "josh@example.com" }));
    expect((await verify(post({ email: "josh@example.com", code: "123 456" }))).status).toBe(200);
    expect(state.jar.has(SESSION_COOKIE)).toBe(true);
    expect((await listPlayers()).status).toBe(403);
  });

  it("signs the coach in as the coach", async () => {
    await sendCode(post({ email: "coach@example.com" }));
    expect((await verify(post({ email: "Coach@example.com", code: "123456" }))).status).toBe(200);
    expect((await listPlayers()).status).toBe(200);
  });

  it("refuses wrong codes and then stops checking them", async () => {
    await sendCode(post({ email: "coach@example.com" }));
    for (let i = 0; i < 5; i++) expect((await verify(post({ email: "coach@example.com", code: "000000" }))).status).toBe(400);
    expect((await verify(post({ email: "coach@example.com", code: "123456" }))).status).toBe(429);
    expect(state.jar.has(SESSION_COOKIE)).toBe(false);
    await repo.rateLimitReset("wrong-code:email:coach@example.com");
  });

  it("never asks Supabase about more wrong codes than the cap, even all at once", async () => {
    await sendCode(post({ email: "josh@example.com" }));
    supabaseCalls.length = 0;
    const statuses = await Promise.all(
      Array.from({ length: 20 }, (_, i) => verify(post({ email: "josh@example.com", code: String(100000 + i) }))).map(async (r) => (await r).status),
    );
    expect(supabaseCalls.filter((p) => p === "/auth/v1/verify")).toHaveLength(5);
    expect(statuses.filter((s) => s === 400)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(15);
    await repo.rateLimitReset("wrong-code:email:josh@example.com");
  });

  it("does not count checks Supabase could not answer as wrong codes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await sendCode(post({ email: "coach@example.com" }));
    verifyOutages = 6;
    for (let i = 0; i < 6; i++) expect((await verify(post({ email: "coach@example.com", code: "123456" }))).status).toBe(503);
    expect((await verify(post({ email: "coach@example.com", code: "123456" }))).status).toBe(200);
    expect(state.jar.has(SESSION_COOKIE)).toBe(true);
    vi.mocked(console.error).mockRestore();
  });

  it("does not check codes for emails off the team", async () => {
    expect((await verify(post({ email: "stranger@example.com", code: "123456" }))).status).toBe(403);
    expect(supabaseCalls).toEqual([]);
  });

  it("signs out", async () => {
    await sendCode(post({ email: "coach@example.com" }));
    await verify(post({ email: "coach@example.com", code: "123456" }));
    const res = await signOut(post({}));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("http://localhost/sign-in");
    expect(state.jar.has(SESSION_COOKIE)).toBe(false);
  });

  it("has no development sign-in once Supabase is set up", async () => {
    expect((await devSignIn(post({ as: "coach" }))).status).toBe(404);
  });

  it("offers development sign-in without Supabase outside production", async () => {
    vi.stubEnv("SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "");
    expect((await sendCode(post({ email: "josh@example.com" }))).status).toBe(503);
    expect((await devSignIn(post({ as: "coach" }))).status).toBe(200);
    expect((await listPlayers()).status).toBe(200);
    vi.stubEnv("NODE_ENV", "production");
    expect((await devSignIn(post({ as: "coach" }))).status).toBe(404);
  });
});

describe("linking a player's email", () => {
  it("refuses an email or name another player has, changing nothing", async () => {
    vi.stubEnv("SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "");
    await devSignIn(post({ as: "coach" }));
    const { PATCH } = await import("../players/[id]/route");
    const ryan = (await repo.getPlayerBySlug("ryan"))!;
    const ctx = { params: Promise.resolve({ id: ryan.id }) };
    const patch = (body: unknown) => PATCH(new Request("http://localhost/api/players", { method: "PATCH", body: JSON.stringify(body) }), ctx);
    const emailTaken = await patch({ name: "Ryan B", email: "JOSH@example.com" });
    expect(emailTaken.status).toBe(409);
    expect(await emailTaken.json()).toEqual({ error: "That email is already linked to another player" });
    const nameTaken = await patch({ name: "josh", email: "ryan@example.com" });
    expect(nameTaken.status).toBe(409);
    expect(await nameTaken.json()).toEqual({ error: "Another player already has that name" });
    expect((await repo.listRoster()).find((p) => p.id === ryan.id)).toMatchObject({ name: "Ryan", email: null });
    const ok = await patch({ email: " Ryan@Example.com " });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { player: { email: string } }).player.email).toBe("ryan@example.com");
    expect((await patch({ email: "nope" })).status).toBe(400);
    expect((await patch({ email: null })).status).toBe(200);
  });
});
