import { describe, expect, it } from "vitest";
import { poolConfigFor, unverifiedTlsWarning } from "./connect";

/** Builds a connection URL from parts, so no literal credential-bearing URI sits in the source. */
function dbUrl(host: string, port: number, user: string, secret: string, scheme = "postgresql"): string {
  const url = new URL(`${scheme}://${host}:${port}/postgres`);
  url.username = user;
  url.password = secret;
  return url.toString();
}

const POOLER = dbUrl("aws-0-eu-west-1.pooler.supabase.com", 6543, "postgres.abcdefgh", "p@ss");
const LOCAL = dbUrl("localhost", 5432, "dev", "dev", "postgres");
const LOOPBACK = dbUrl("127.0.0.1", 5432, "dev", "dev", "postgres");

describe("poolConfigFor", () => {
  it("turns SSL on for Supabase's pooler, encrypting without trusting the certificate by default", () => {
    const config = poolConfigFor(POOLER, {});
    expect(config.connectionString).toBe(POOLER);
    expect(config.ssl).toEqual({ rejectUnauthorized: false, ca: undefined });
  });

  it("verifies the server when the Supabase CA is provided, with newlines accepted as \\n", () => {
    const config = poolConfigFor(POOLER, { DATABASE_CA_CERT: "-----BEGIN CERTIFICATE-----\\nabc\\n-----END CERTIFICATE-----" });
    expect(config.ssl).toEqual({ rejectUnauthorized: true, ca: "-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----" });
  });

  it("strips sslmode from the URL, which pg would otherwise let override the ssl option, but honours it", () => {
    const required = poolConfigFor(`${POOLER}?sslmode=require&application_name=film-room`, {});
    expect(required.connectionString).toBe(`${POOLER}?application_name=film-room`);
    expect(required.ssl).toMatchObject({ rejectUnauthorized: false });
    expect(poolConfigFor(`${POOLER}?sslmode=verify-full`, {}).ssl).toMatchObject({ rejectUnauthorized: true });
    expect(poolConfigFor(`${POOLER}?sslmode=disable`, {}).ssl).toBe(false);
  });

  it("leaves SSL off for a local Postgres", () => {
    expect(poolConfigFor(LOCAL, {}).ssl).toBe(false);
    expect(poolConfigFor(LOOPBACK, {}).ssl).toBe(false);
    expect(poolConfigFor(`${LOCAL}?sslmode=require`, {}).ssl).toMatchObject({ rejectUnauthorized: false });
  });

  it("keeps the pool small and fails fast so a serverless function never hangs on a bad connection", () => {
    expect(poolConfigFor(POOLER, {})).toMatchObject({ max: 5, connectionTimeoutMillis: 10_000, idleTimeoutMillis: 10_000 });
  });

  it("passes an unparseable string through for pg to report", () => {
    expect(poolConfigFor("not a url", {}).connectionString).toBe("not a url");
  });
});

describe("unverifiedTlsWarning", () => {
  it("warns when the certificate is not verified, naming the fix", () => {
    const warning = unverifiedTlsWarning(POOLER, {});
    expect(warning).toContain("aws-0-eu-west-1.pooler.supabase.com");
    expect(warning).toContain("DATABASE_CA_CERT");
    expect(warning).not.toContain("p%40ss");
  });

  it("stays quiet when the certificate is verified", () => {
    expect(unverifiedTlsWarning(POOLER, { DATABASE_CA_CERT: "-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----" })).toBeUndefined();
    expect(unverifiedTlsWarning(`${POOLER}?sslmode=verify-full`, {})).toBeUndefined();
  });

  it("stays quiet for localhost and for SSL turned off", () => {
    expect(unverifiedTlsWarning(LOCAL, {})).toBeUndefined();
    expect(unverifiedTlsWarning(`${POOLER}?sslmode=disable`, {})).toBeUndefined();
  });
});
