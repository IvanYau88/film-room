import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LIMITS } from "@/auth/rate-limit";
import { readSessionToken, SESSION_COOKIE } from "@/auth/session";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";

/** Accounts, invites and passwords end to end through the routes, as the browser calls them. */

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

const { POST: signUp } = await import("./sign-up/route");
const { POST: signIn } = await import("./sign-in/route");
const { POST: join } = await import("./join/route");
const { POST: devSignIn } = await import("./dev/route");
const { POST: signOut } = await import("./sign-out/route");
const { POST: changePassword } = await import("../account/password/route");
const invite = await import("../team/invite/route");
const account = await import("../team/accounts/[id]/route");
const { POST: resetPassword } = await import("../team/accounts/[id]/password/route");
const { GET: listPlayers } = await import("../players/route");
const { GET: strokes } = await import("../clips/[id]/strokes/route");

const SECRET = "test-secret-test-secret-test-secret-0123";
const SETUP = "let-me-coach-2026";

let handle: DbHandle;
let repo: Repo;
let testNumber = 0;

const post = (body: unknown) =>
  new Request("http://localhost/api/x", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const status = async (res: Promise<Response> | Response) => (await res).status;
const errorOf = async (res: Promise<Response> | Response) => ((await (await res).json()) as { error: string }).error;

/** Who the session cookie now says is signed in (a fresh browser per call to `browser`). */
const cookieAccount = () => {
  const sub = readSessionToken(state.jar.get(SESSION_COOKIE), SECRET);
  return sub?.kind === "account" ? sub.accountId : null;
};
const browser = () => state.jar.clear();

/** The players list answers 200 to the coach, 403 to anyone else signed in, 401 when signed out. */
const playersStatus = () => status(listPlayers());

async function signUpAs(username: string, extra: Record<string, unknown> = {}) {
  browser();
  return signUp(post({ username, password: "a good password", ...extra }));
}

async function coachInvite(): Promise<string> {
  await signUpAs(`coach${++testNumber}`, { code: SETUP });
  return ((await (await invite.POST()).json()) as { code: string }).code;
}

beforeAll(async () => {
  handle = await connectPglite();
  await migrateAndSeed(handle);
  repo = createRepo(handle.db);
  state.repo = Promise.resolve(repo);
}, 60_000);

afterAll(async () => {
  await handle.close();
});

beforeEach(() => {
  browser();
  state.ip = `203.0.113.${++testNumber}`;
  vi.stubEnv("AUTH_SECRET", SECRET);
  vi.stubEnv("COACH_SETUP_CODE", SETUP);
  return () => vi.unstubAllEnvs();
});

describe("making an account", () => {
  it("signs a new account in, waiting for an invite and seeing nothing", async () => {
    expect(await status(signUpAs(" Waiter@Example.com "))).toBe(201);
    expect(cookieAccount()).not.toBeNull();
    expect((await repo.findAccountForSignIn("waiter@example.com"))?.account.role).toBeNull();
    expect(await playersStatus()).toBe(403);
  });

  it("refuses a taken username in any case, bad usernames and short passwords", async () => {
    await signUpAs("taken");
    expect(await status(signUpAs("TAKEN"))).toBe(409);
    expect(await status(signUpAs("no spaces please"))).toBe(400);
    browser();
    const short = signUp(post({ username: "shorty", password: "1234567" }));
    expect(await errorOf(short)).toMatch(/at least 8/);
    expect(cookieAccount()).toBeNull();
  });

  it("makes a coach with the setup code, and only with it", async () => {
    expect(await status(signUpAs("head-coach", { code: SETUP }))).toBe(201);
    expect(await playersStatus()).toBe(200);
    expect(await status(signUpAs("pretender", { code: "let-me-coach-2025" }))).toBe(400);
    expect(await repo.findAccountForSignIn("pretender")).toBeNull();
    vi.stubEnv("COACH_SETUP_CODE", "");
    expect(await status(signUpAs("too-late", { code: SETUP }))).toBe(400);
  });

  it("joins as a player with the invite, then waits for the coach to link a name", async () => {
    const code = await coachInvite();
    expect(await status(signUpAs("newbie", { code: code.toLowerCase().replace(/(.{4})/g, "$1-") }))).toBe(201);
    expect((await repo.findAccountForSignIn("newbie"))?.account).toMatchObject({ role: "player", playerId: null });
    expect(await playersStatus()).toBe(403);
  });

  it("caps sign-ups per network and per username", async () => {
    state.ip = "198.51.100.200";
    for (let i = 0; i < LIMITS.signUpPerIp.max; i++) await repo.rateLimitHit(`sign-up:ip:${state.ip}`, LIMITS.signUpPerIp.windowSec);
    expect(await errorOf(signUpAs("flood"))).toMatch(/Too many accounts/);
    state.ip = "198.51.100.201";
    for (let i = 0; i < LIMITS.signUpPerUsername.max; i++) await signUpAs("popular");
    expect(await status(signUpAs("popular"))).toBe(429);
  });
});

describe("signing in", () => {
  it("signs in with the right password, in any username case", async () => {
    await signUpAs("returning");
    browser();
    expect(await status(signIn(post({ username: "Returning", password: "a good password" })))).toBe(200);
    expect(cookieAccount()).toBe((await repo.findAccountForSignIn("returning"))!.account.id);
  });

  it("gives the same answer for a wrong password and an unknown username", async () => {
    await signUpAs("guarded");
    browser();
    expect(await errorOf(signIn(post({ username: "guarded", password: "wrong password" })))).toBe("Wrong username or password");
    expect(await errorOf(signIn(post({ username: "nobody-here", password: "wrong password" })))).toBe("Wrong username or password");
    expect(cookieAccount()).toBeNull();
  });

  it("stops checking a network's passwords after 5 wrong ones for a username, even all at once, and still lets the owner in", async () => {
    await signUpAs("target");
    browser();
    const guesser = state.ip;
    const guesses = Array.from({ length: 12 }, (_, i) => `wrong password ${i}`);
    const statuses = await Promise.all(guesses.map((guess) => status(signIn(post({ username: "target", password: guess })))));
    expect(statuses.filter((s) => s === 400)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(7);
    expect(await status(signIn(post({ username: "target", password: "a good password" })))).toBe(429);
    // The owner, on another network, is not locked out by the stranger's guesses.
    state.ip = "203.0.113.250";
    expect(await status(signIn(post({ username: "target", password: "a good password" })))).toBe(200);
    state.ip = guesser;
  });

  it("joins the team when signing in through an invite link", async () => {
    await signUpAs("late-joiner");
    const code = await coachInvite();
    browser();
    expect(await status(signIn(post({ username: "late-joiner", password: "a good password", code })))).toBe(200);
    expect((await repo.findAccountForSignIn("late-joiner"))?.account.role).toBe("player");
  });

  it("signs out", async () => {
    await signUpAs("leaver");
    const res = await signOut(post({}));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("http://localhost/sign-in");
    expect(state.jar.has(SESSION_COOKIE)).toBe(false);
  });

  it("refuses to sign anyone in without AUTH_SECRET in production", async () => {
    vi.stubEnv("AUTH_SECRET", "");
    vi.stubEnv("NODE_ENV", "production");
    expect(await status(signUpAs("nosecret"))).toBe(503);
    expect(await status(signIn(post({ username: "returning", password: "a good password" })))).toBe(503);
  });
});

describe("joining from the waiting page", () => {
  it("joins with a typed invite code, and refuses wrong ones until it stops checking", async () => {
    const code = await coachInvite();
    await signUpAs("typist");
    for (let i = 0; i < 5; i++) expect(await status(join(post({ code: "WRONGWRONGWR" })))).toBe(400);
    expect(await status(join(post({ code })))).toBe(429);
    await repo.rateLimitReset(`wrong-code:username-ip:typist:${state.ip}`);
    expect(await join(post({ code })).then((r) => r.json())).toEqual({ role: "player" });
  });

  it("stops working once the coach makes a new link or turns invites off", async () => {
    const old = await coachInvite();
    const coachCookie = state.jar.get(SESSION_COOKIE)!;
    const fresh = ((await (await invite.POST()).json()) as { code: string }).code;
    await signUpAs("slowpoke");
    expect(await status(join(post({ code: old })))).toBe(400);
    state.jar.set(SESSION_COOKIE, coachCookie);
    expect(await status(invite.DELETE())).toBe(204);
    await signUpAs("slowpoke2");
    expect(await status(join(post({ code: fresh })))).toBe(400);
  });

  it("needs a signed-in account", async () => {
    expect(await status(join(post({ code: "ABCDEFGHJKMN" })))).toBe(401);
  });
});

describe("the coach's Team page", () => {
  it("links a player's account to a roster name, which shows them their own clips only", async () => {
    const code = await coachInvite();
    const coachCookie = state.jar.get(SESSION_COOKIE)!;
    await signUpAs("joshie", { code });
    const joshie = cookieAccount()!;
    const joel = (await repo.getPlayerBySlug("joel"))!;
    const film = await repo.createFilm({ title: "Finals", youtubeId: "bbbbbbbbbbb", filmedOn: "2026-10-05" });
    const clip = await repo.createClip(film.id, { startSec: 1, endSec: 4, tag: "positive", playerIds: [joel.id] });
    expect(await status(strokes(new Request("http://localhost/api/x"), ctx(clip.id)))).toBe(403);

    const playerCookie = state.jar.get(SESSION_COOKIE)!;
    state.jar.set(SESSION_COOKIE, coachCookie);
    const link = (id: string, playerId: string | null) =>
      account.PATCH(new Request("http://localhost/api/x", { method: "PATCH", body: JSON.stringify({ playerId }) }), ctx(id));
    expect(await status(link(joshie, joel.id))).toBe(200);
    await signUpAs("imposter", { code });
    const imposter = cookieAccount()!;
    state.jar.set(SESSION_COOKIE, coachCookie);
    expect(await errorOf(link(imposter, joel.id))).toBe("That player is already linked to another account");
    expect(await errorOf(link(imposter, "0b5a3c1e-8a1b-4c55-9a51-0e5d6f0b1a2c"))).toBe("Player not found");

    state.jar.set(SESSION_COOKIE, playerCookie);
    expect(await status(strokes(new Request("http://localhost/api/x"), ctx(clip.id)))).toBe(200);
    expect(await playersStatus()).toBe(403);
  });

  it("resets a forgotten password to one the coach hands over, signing the player out everywhere", async () => {
    await coachInvite();
    const coachCookie = state.jar.get(SESSION_COOKIE)!;
    const coachId = cookieAccount()!;
    await signUpAs("forgetful");
    const forgetful = cookieAccount()!;
    await repo.joinTeam(forgetful, "player");
    browser();
    await signIn(post({ username: "forgetful", password: "a good password" }));
    const oldCookie = state.jar.get(SESSION_COOKIE)!;

    state.jar.set(SESSION_COOKIE, coachCookie);
    expect(await status(resetPassword(post({}), ctx(coachId)))).toBe(400);
    const { password: temporary } = (await (await resetPassword(post({}), ctx(forgetful))).json()) as { password: string };
    expect(temporary).toMatch(/^\w{4}-\w{4}-\w{4}$/);

    state.jar.set(SESSION_COOKIE, oldCookie);
    expect(await playersStatus()).toBe(401);
    browser();
    expect(await status(signIn(post({ username: "forgetful", password: "a good password" })))).toBe(400);
    expect(await status(signIn(post({ username: "forgetful", password: temporary })))).toBe(200);

    expect(await status(changePassword(post({ current: temporary, password: temporary })))).toBe(400);
    expect(await status(changePassword(post({ current: "not it at all", password: "my own password" })))).toBe(400);
    expect(await status(changePassword(post({ current: temporary, password: "my own password" })))).toBe(200);
    expect(cookieAccount()).toBe(forgetful);
    expect(await status(join(post({ code: "nothing" })))).not.toBe(401);
    browser();
    expect(await status(signIn(post({ username: "forgetful", password: "my own password" })))).toBe(200);
  });

  it("takes an account off the team at once, but never the coach's own", async () => {
    const code = await coachInvite();
    const coachCookie = state.jar.get(SESSION_COOKIE)!;
    const coachId = cookieAccount()!;
    await signUpAs("quitter", { code });
    const quitter = cookieAccount()!;
    const quitterCookie = state.jar.get(SESSION_COOKIE)!;
    state.jar.set(SESSION_COOKIE, coachCookie);
    const del = (id: string) => account.DELETE(new Request("http://localhost/api/x", { method: "DELETE" }), ctx(id));
    expect(await status(del(coachId))).toBe(400);
    expect(await status(del(quitter))).toBe(204);
    expect(await status(del(quitter))).toBe(404);
    state.jar.set(SESSION_COOKIE, quitterCookie);
    expect(await status(join(post({ code })))).toBe(401);
    browser();
    await signIn(post({ username: "quitter", password: "a good password" }));
    expect((await repo.getAccount(quitter))?.role).toBeNull();
    expect(await playersStatus()).toBe(403);
  });
});

describe("development sign-in", () => {
  it("is offered only without AUTH_SECRET outside production", async () => {
    expect(await status(devSignIn(post({ as: "coach" })))).toBe(404);
    vi.stubEnv("AUTH_SECRET", "");
    expect(await status(devSignIn(post({ as: "coach" })))).toBe(200);
    expect(await playersStatus()).toBe(200);
    vi.stubEnv("NODE_ENV", "production");
    expect(await status(devSignIn(post({ as: "coach" })))).toBe(404);
    expect(await playersStatus()).toBe(401);
  });
});
