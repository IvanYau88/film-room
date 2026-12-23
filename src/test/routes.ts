import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, vi } from "vitest";
import { SESSION_COOKIE } from "@/auth/session";
import type { Account } from "@/auth/viewer";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { makeAccount, sessionToken } from "@/test/accounts";
import { prepareRun } from "@/tracking/import";

/**
 * The app's routes called as a browser calls them, on a seeded database of the test file's own.
 * vi.mock only reaches the file it stands in, so each test file puts this module behind the two imports itself:
 *
 *   vi.mock("next/headers", () => import("@/test/routes"));
 *   vi.mock("@/db", () => import("@/test/routes"));
 */

export const SECRET = "test-secret-test-secret-test-secret-0123";

/** The browser's cookies. */
export const jar = new Map<string, string>();
/** The headers of every request (`x-forwarded-for` for the sign-in limits). */
export const requestHeaders = new Headers();

export const cookies = async () => ({
  get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
  set: (name: string, value: string) => void jar.set(name, value),
  delete: (name: string) => void jar.delete(name),
});
export const headers = async () => requestHeaders;
export const getRepo = async () => repo;

export let handle: DbHandle;
export let repo: Repo;

/** `setup` runs in the same hook: Vitest's own 10 s limit is too short for database work on a busy machine. */
export function openDatabase(setup?: () => Promise<unknown>) {
  beforeAll(async () => {
    handle = await connectPglite();
    await migrateAndSeed(handle);
    repo = createRepo(handle.db);
    await setup?.();
  }, 60_000);
  afterAll(() => handle.close());
}

export const signInAs = (account: Account) => void jar.set(SESSION_COOKIE, sessionToken(account, SECRET));

const REAL_RUN = new URL("../../tracker/tests/fixtures/schema/real-run/", import.meta.url);

/** The first 10 s of a real tracking result, for a test to change before saving it. */
export function realRun() {
  const header = JSON.parse(readFileSync(new URL("header.json", REAL_RUN), "utf8"));
  header.chunks.items = header.chunks.items.slice(0, 1);
  return { header, chunk: readFileSync(new URL("0000.json.gz", REAL_RUN)) };
}

export const saveRun = async (film: string, { header, chunk }: { header: unknown; chunk: Buffer } = realRun()) =>
  repo.saveTrackingRun(film, await prepareRun({ header: async () => header, chunk: async () => chunk }));

export let filmId: string;
export let runId: string;

/** Every test gets a new film with `run` as its tracking, and an admin signed in with tracking on. */
export function filmPerTest(run = realRun) {
  let admin: Account;
  openDatabase(async () => {
    admin = await makeAccount(repo, "admin", "admin");
  });
  beforeEach(async () => {
    vi.stubEnv("AUTH_SECRET", SECRET);
    vi.stubEnv("TRACKING_ENABLED", "true");
    signInAs(admin);
    filmId = (await repo.createFilm({ title: "Film", youtubeId: "n12f7Z8FtZE", filmedOn: "2026-10-26" })).id;
    runId = (await saveRun(filmId, run())).id;
    return async () => {
      vi.unstubAllEnvs();
      await repo.deleteFilm(filmId);
    };
  });
}

/** The second argument of a film's routes. */
export const params = (id = filmId) => ({ params: Promise.resolve({ id }) });
export const req = (method: string, body?: unknown, query = "") =>
  new Request(`http://localhost/api/x${query}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
