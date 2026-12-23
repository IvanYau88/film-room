import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { HelperKeyInfo } from "@/lib/types";
import { makeAccount } from "@/test/accounts";
import { openDatabase, repo, req, SECRET, signInAs } from "@/test/routes";
import { helperKeyHash, HELPER_KEY_PREFIX } from "@/tracking/helper-auth";

vi.mock("next/headers", () => import("@/test/routes"));
vi.mock("@/db", () => import("@/test/routes"));

const keysRoute = await import("./route");
const keyRoute = await import("./[id]/route");

openDatabase();
beforeAll(async () => {
  const admin = await makeAccount(repo, "admin", "admin");
  vi.stubEnv("AUTH_SECRET", SECRET);
  signInAs(admin);
});

afterAll(() => vi.unstubAllEnvs());

beforeEach(async () => {
  for (const k of await repo.listHelperKeys()) await repo.deleteHelperKey(k.id);
});

const post = (name: string) => keysRoute.POST(req("POST", { name }));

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
    const res = await keyRoute.DELETE(req("DELETE"), { params: Promise.resolve({ id: keys[0]!.id }) });
    expect(((await res.json()) as { keys: HelperKeyInfo[] }).keys).toEqual([]);
    expect(await repo.useHelperKey(helperKeyHash(key))).toBe(false);
    expect((await post("   ")).status).toBe(400);
  });
});
