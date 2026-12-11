import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "@/auth/session";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import type { HelperKeyInfo } from "@/lib/types";
import { makeAccount, sessionToken } from "@/test/accounts";
import { helperKeyHash, HELPER_KEY_PREFIX } from "@/tracking/helper-auth";

const state = vi.hoisted(() => ({ jar: new Map<string, string>(), repo: null as Promise<unknown> | null }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (state.jar.has(name) ? { name, value: state.jar.get(name)! } : undefined),
    set: (name: string, value: string) => void state.jar.set(name, value),
    delete: (name: string) => void state.jar.delete(name),
  }),
  headers: async () => new Headers(),
}));
vi.mock("@/db", () => ({ getRepo: () => state.repo }));

const keysRoute = await import("./route");
const keyRoute = await import("./[id]/route");

const SECRET = "test-secret-test-secret-test-secret-0123";
let handle: DbHandle;
let repo: Repo;

beforeAll(async () => {
  handle = await connectPglite();
  await migrateAndSeed(handle);
  repo = createRepo(handle.db);
  state.repo = Promise.resolve(repo);
  const admin = await makeAccount(repo, "admin", "admin");
  vi.stubEnv("AUTH_SECRET", SECRET);
  state.jar.set(SESSION_COOKIE, sessionToken(admin, SECRET));
}, 60_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  await handle.close();
});

beforeEach(async () => {
  for (const k of await repo.listHelperKeys()) await repo.deleteHelperKey(k.id);
});

const post = (name: string) => keysRoute.POST(new Request("http://localhost/api/x", { method: "POST", body: JSON.stringify({ name }) }));

describe("helper keys", () => {
  it("shows a new key once and keeps only its hash", async () => {
    const res = await post("  Sam's laptop ");
    expect(res.status).toBe(201);
    const { key, keys } = (await res.json()) as { key: string; keys: HelperKeyInfo[] };
    expect(key.startsWith(HELPER_KEY_PREFIX)).toBe(true);
    expect(keys.map((k) => [k.name, k.lastSeenAt])).toEqual([["Sam's laptop", null]]);
    const listed = JSON.stringify(await (await keysRoute.GET()).json());
    expect(listed).not.toContain(key);
    expect(listed).not.toContain(helperKeyHash(key));
    expect(await repo.useHelperKey(helperKeyHash(key))).toBe(true);
    expect(await repo.useHelperKey(helperKeyHash(`${key}x`))).toBe(false);
  });

  it("removes a key and refuses a blank name", async () => {
    const { key, keys } = (await (await post("Rental")).json()) as { key: string; keys: HelperKeyInfo[] };
    const res = await keyRoute.DELETE(new Request("http://localhost/api/x", { method: "DELETE" }), { params: Promise.resolve({ id: keys[0]!.id }) });
    expect(((await res.json()) as { keys: HelperKeyInfo[] }).keys).toEqual([]);
    expect(await repo.useHelperKey(helperKeyHash(key))).toBe(false);
    expect((await post("   ")).status).toBe(400);
  });
});
