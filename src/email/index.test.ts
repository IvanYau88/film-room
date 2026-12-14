import { describe, expect, it, vi } from "vitest";
import { createMailer, lastMockEmail, resolveEmailConfig } from ".";
import { createResendMailer } from "./resend";

const RESEND = { EMAIL_PROVIDER: "resend", RESEND_API_KEY: "re_test_key", EMAIL_FROM: "Film Room <team@example.com>" };

describe("resolveEmailConfig", () => {
  it("uses the mock with no key in development, links to localhost, and can send (to the log)", () => {
    expect(resolveEmailConfig({ NODE_ENV: "development" })).toEqual({ provider: "mock", ready: true, appUrl: "http://localhost:3000", mock: true });
    expect(resolveEmailConfig({ NODE_ENV: "development", PORT: "3100" }).appUrl).toBe("http://localhost:3100");
  });

  it("sends nothing in production without a real provider, so nothing promises an email", () => {
    expect(resolveEmailConfig({ NODE_ENV: "production", APP_URL: "https://films.example.com" })).toMatchObject({ provider: "mock", ready: false, mock: false });
    expect(resolveEmailConfig({ NODE_ENV: "production", EMAIL_PROVIDER: "mock", APP_URL: "https://films.example.com" }).ready).toBe(false);
  });

  it("needs Resend's key, a sender and the site's address", () => {
    expect(resolveEmailConfig({ NODE_ENV: "production", ...RESEND, APP_URL: "https://films.example.com/" })).toEqual({
      provider: "resend",
      ready: true,
      appUrl: "https://films.example.com",
      mock: false,
    });
    expect(resolveEmailConfig({ NODE_ENV: "production", ...RESEND, EMAIL_FROM: "" }).ready).toBe(false);
    expect(resolveEmailConfig({ NODE_ENV: "production", ...RESEND, RESEND_API_KEY: " " }).ready).toBe(false);
    expect(resolveEmailConfig({ NODE_ENV: "production", ...RESEND }).ready).toBe(false);
  });

  it("picks Resend when only its key is set, and refuses an unknown provider", () => {
    expect(resolveEmailConfig({ RESEND_API_KEY: "re_x" }).provider).toBe("resend");
    expect(resolveEmailConfig({ EMAIL_PROVIDER: "carrier-pigeon" })).toMatchObject({ provider: null, ready: false });
  });

  it("takes the production address from Vercel when APP_URL is unset, and never a plain http one", () => {
    expect(resolveEmailConfig({ NODE_ENV: "production", ...RESEND, VERCEL_PROJECT_PRODUCTION_URL: "film-room.example.app" }).appUrl).toBe("https://film-room.example.app");
    expect(resolveEmailConfig({ NODE_ENV: "production", ...RESEND, APP_URL: "http://films.example.com" })).toMatchObject({ appUrl: null, ready: false });
  });
});

describe("mailers", () => {
  it("the mock writes the email to the log and keeps the last one", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    await createMailer({ NODE_ENV: "development" })!.send({ to: "sam@example.com", subject: "Hi", text: "Link: http://x" });
    expect(lastMockEmail()).toEqual({ to: "sam@example.com", subject: "Hi", text: "Link: http://x" });
    expect(log.mock.calls[0]![0]).toContain("Link: http://x");
    log.mockRestore();
  });

  it("no mailer when nothing can send", () => {
    expect(createMailer({ NODE_ENV: "production" })).toBeNull();
  });

  it("Resend gets one plain-text email with the key as a bearer token", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ id: "1" }), { status: 200 }));
    await createResendMailer("re_key", "Film Room <team@example.com>", fetchImpl).send({ to: "sam@example.com", subject: "S", text: "T" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer re_key");
    expect(JSON.parse(init.body as string)).toEqual({ from: "Film Room <team@example.com>", to: ["sam@example.com"], subject: "S", text: "T" });
  });

  it("a refused send throws with Resend's reason and never the key", async () => {
    const fetchImpl = vi.fn(async () => new Response('{"message":"The example.com domain is not verified"}', { status: 403 }));
    const sending = createResendMailer("re_secret_key", "a@example.com", fetchImpl).send({ to: "b@example.com", subject: "S", text: "T" });
    await expect(sending).rejects.toThrow(/not verified/);
    await expect(sending).rejects.not.toThrow(/re_secret_key/);
  });
});
