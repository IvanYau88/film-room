import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { RESET_MINUTES, RESET_REQUESTED } from "@/auth/password-reset";
import { readSessionToken, SESSION_COOKIE } from "@/auth/session";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { lastMockEmail } from "@/email";

/** Email on accounts and emailed password reset, end to end through the routes, with the mock mailer. */

const state = vi.hoisted(() => ({ jar: new Map<string, string>(), repo: null as Promise<unknown> | null, ip: "203.0.113.7", after: [] as Promise<unknown>[] }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (state.jar.has(name) ? { name, value: state.jar.get(name)! } : undefined),
    set: (name: string, value: string) => void state.jar.set(name, value),
    delete: (name: string) => void state.jar.delete(name),
  }),
  headers: async () => new Headers({ "x-forwarded-for": state.ip }),
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => Promise<unknown>) => void state.after.push(Promise.resolve().then(task)),
}));
vi.mock("@/db", () => ({ getRepo: () => state.repo }));

const { POST: signUp } = await import("./sign-up/route");
const { POST: signIn } = await import("./sign-in/route");
const { POST: forgot } = await import("./forgot-password/route");
const { POST: reset } = await import("./reset-password/route");
const { POST: verify } = await import("./verify-email/route");
const { GET: devMail } = await import("./dev/mail/route");
const { POST: saveEmail } = await import("../account/email/route");

const SECRET = "test-secret-test-secret-test-secret-0123";
let handle: DbHandle;
let repo: Repo;
let n = 0;

const post = (body: unknown) => new Request("http://localhost/api/x", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const json = async (res: Response | Promise<Response>) => (await (await res).json()) as Record<string, unknown>;
const status = async (res: Response | Promise<Response>) => (await res).status;

/** Wait for what the routes left to run after answering (the emails). */
async function settle() {
  while (state.after.length) await state.after.shift();
}
async function lastLink(path: string): Promise<string> {
  await settle();
  const text = lastMockEmail()?.text ?? "";
  const token = new RegExp(`/${path}\\?token=([\\w.-]+)`).exec(text)?.[1];
  if (!token) throw new Error(`no ${path} link in ${text}`);
  return token;
}

/** A new account signed up in a fresh browser (and a fresh network, so the caps of one test do not reach the next). */
async function account(email?: string) {
  n++;
  state.ip = `203.0.113.${n}`;
  state.jar.clear();
  const username = `user${n}`;
  expect(await status(signUp(post({ username, password: "first password", ...(email ? { email } : {}) })))).toBe(201);
  const session = readSessionToken(state.jar.get(SESSION_COOKIE), SECRET);
  if (session?.kind !== "account") throw new Error("not signed in");
  return { username, id: session.accountId };
}

async function confirmed(email: string) {
  const who = await account(email);
  expect(await json(verify(post({ token: await lastLink("verify-email") })))).toEqual({ confirmed: true, email });
  return who;
}

const signInStatus = (username: string, password: string) => {
  state.jar.clear();
  return status(signIn(post({ username, password })));
};

beforeAll(async () => {
  handle = await connectPglite();
  await migrateAndSeed(handle);
  repo = createRepo(handle.db);
  state.repo = Promise.resolve(repo);
}, 60_000);
afterAll(async () => handle.close());
beforeEach(() => {
  vi.stubEnv("AUTH_SECRET", SECRET);
  vi.stubEnv("EMAIL_PROVIDER", "mock");
  vi.stubEnv("NODE_ENV", "test");
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(async () => {
  await settle();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("an account's email", () => {
  it("is saved unconfirmed at sign-up and confirmed from the emailed link", async () => {
    const { id } = await account("Sam.One@Example.com");
    expect(await repo.getOwnEmail(id)).toEqual({ email: "sam.one@example.com", verified: false });
    expect(lastMockEmail()?.to).toBe("sam.one@example.com");
    await verify(post({ token: await lastLink("verify-email") }));
    expect(await repo.getOwnEmail(id)).toEqual({ email: "sam.one@example.com", verified: true });
  });

  it("is refused at sign-up when it is not an address, before the account is made", async () => {
    state.jar.clear();
    expect(await json(signUp(post({ username: "bad-email-user", password: "first password", email: "not an email" })))).toEqual({ error: "That does not look like an email address" });
    expect(await repo.findAccountForSignIn("bad-email-user")).toBeNull();
  });

  it("can be added, changed and removed on the account page; a change needs confirming again", async () => {
    const { id } = await confirmed("first@example.com");
    expect(await json(saveEmail(post({ email: "first@example.com", password: "first password" })))).toEqual({ email: "first@example.com", verified: true });
    const oldLink = await lastLink("verify-email");
    expect(await json(saveEmail(post({ email: "Second@Example.com", password: "first password" })))).toEqual({ email: "second@example.com", verified: false });
    expect(lastMockEmail()?.to).toBe("second@example.com");
    expect(await json(verify(post({ token: oldLink })))).toEqual({ error: "This link is for an email the account no longer uses." });
    expect(await json(saveEmail(post({ email: "", password: "first password" })))).toEqual({ email: null, verified: false });
    expect(await repo.getOwnEmail(id)).toEqual({ email: null, verified: false });
  });

  it("never reaches the Team page's list of accounts", async () => {
    const { id } = await confirmed("private@example.com");
    await repo.joinTeam(id, "player");
    const listed = await repo.listTeamAccounts();
    expect(listed.some((a) => a.id === id)).toBe(true);
    expect(JSON.stringify(listed)).not.toContain("private@example.com");
  });

  it("can be typed by two accounts, but only the first to confirm it keeps it, and typing it tells nobody", async () => {
    await confirmed("shared@example.com");
    await account();
    expect(await json(saveEmail(post({ email: "shared@example.com", password: "first password" })))).toEqual({ email: "shared@example.com", verified: false });
    expect(await json(verify(post({ token: await lastLink("verify-email") })))).toEqual({ error: "This email is already confirmed on another account." });
  });

  it("takes the account's current password, since the email can reset it", async () => {
    const { id } = await account();
    expect(await json(saveEmail(post({ email: "thief@example.com", password: "a wrong guess" })))).toEqual({ error: "Your password is not right" });
    expect(await repo.getOwnEmail(id)).toEqual({ email: null, verified: false });
  });

  it("confirmation emails are capped per account", async () => {
    await account();
    for (let i = 0; i < 5; i++) expect(await status(saveEmail(post({ email: `try${i}@example.com`, password: "first password" })))).toBe(200);
    expect(await json(saveEmail(post({ email: "try9@example.com", password: "first password" })))).toEqual({ error: "Too many confirmation emails just now. Wait an hour, then try again." });
  });
});

describe("forgot password", () => {
  it("answers the same for a known account, an unknown one and one with no confirmed email", async () => {
    const known = await confirmed("known@example.com");
    const unconfirmed = await account("unconfirmed@example.com");
    const answers = [];
    for (const identifier of [known.username, "known@example.com", "nobody-here", "nobody@example.com", unconfirmed.username, "unconfirmed@example.com"]) {
      const res = await forgot(post({ identifier }));
      answers.push({ status: res.status, body: await res.json() });
    }
    expect(answers.every((a) => a.status === 200 && JSON.stringify(a.body) === JSON.stringify({ message: RESET_REQUESTED }))).toBe(true);
  });

  it("mails a link that sets a new password once, signs the account out everywhere, and drops its other links", async () => {
    const { username, id } = await confirmed("reset.me@example.com");
    const before = (await repo.getAccount(id))!.sessionVersion;
    await forgot(post({ identifier: username }));
    const older = await lastLink("reset-password");
    await forgot(post({ identifier: "reset.me@example.com" }));
    const token = await lastLink("reset-password");
    expect(token).not.toBe(older);
    expect(await json(reset(post({ token, password: "short" })))).toEqual({ error: "Use at least 8 characters for your password" });
    expect(await repo.passwordResetUsable((await import("@/auth/password-reset")).hashResetToken(token))).toBe(true);
    expect(await json(reset(post({ token, password: "brand new password" })))).toEqual({ changed: true });
    expect((await repo.getAccount(id))!.sessionVersion).toBe(before + 1);
    expect(await signInStatus(username, "first password")).toBe(400);
    expect(await signInStatus(username, "brand new password")).toBe(200);
    const gone = { error: "This link has expired or was already used. Ask for a new one." };
    expect(await json(reset(post({ token, password: "another password" })))).toEqual(gone);
    expect(await json(reset(post({ token: older, password: "another password" })))).toEqual(gone);
  });

  it("lifts a lockout from wrong passwords, since the locked-out owner is who asks for a link", async () => {
    const { username } = await confirmed("locked@example.com");
    for (let i = 0; i < 6; i++) await signInStatus(username, `wrong guess ${i}`);
    expect(await signInStatus(username, "first password")).toBe(429);
    await forgot(post({ identifier: username }));
    expect(await json(reset(post({ token: await lastLink("reset-password"), password: "unlocked password" })))).toEqual({ changed: true });
    expect(await signInStatus(username, "unlocked password")).toBe(200);
  });

  it("a link stops working after 30 minutes", async () => {
    const { username } = await confirmed("slow@example.com");
    await forgot(post({ identifier: username }));
    const token = await lastLink("reset-password");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + RESET_MINUTES * 60_000 + 1000);
    expect(await json(reset(post({ token, password: "too late password" })))).toEqual({ error: "This link has expired or was already used. Ask for a new one." });
  });

  it("changing the email drops the links sent to the old one", async () => {
    const { username } = await confirmed("old.inbox@example.com");
    await forgot(post({ identifier: username }));
    const token = await lastLink("reset-password");
    await saveEmail(post({ email: "new.inbox@example.com", password: "first password" }));
    expect(await status(reset(post({ token, password: "stolen password" })))).toBe(400);
  });

  it("is capped per network, with words that say nothing about the account", async () => {
    state.ip = "198.51.100.200";
    for (let i = 0; i < 10; i++) expect(await status(forgot(post({ identifier: `someone${i}` })))).toBe(200);
    expect(await json(forgot(post({ identifier: "someone" })))).toEqual({ error: "Too many reset requests from here just now. Wait an hour, then try again." });
  });

  it("is turned off in production with no real provider, and so is the mock mailbox", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(await json(forgot(post({ identifier: "anyone" })))).toEqual({ error: "Password reset by email is not set up here. Ask your coach to reset it." });
    expect(await status(devMail())).toBe(404);
  });
});
