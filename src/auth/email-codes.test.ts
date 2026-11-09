import { describe, expect, it } from "vitest";
import { EmailCodeError, supabaseEmailCodes } from "./email-codes";

type Call = { url: string; init: RequestInit };

function fakeFetch(respond: (url: string, body: Record<string, unknown>) => Response) {
  const calls: Call[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond(url, JSON.parse(String(init.body)) as Record<string, unknown>);
  }) as unknown as typeof fetch;
  return { calls, impl };
}

const config = { url: "https://abc.supabase.co", key: "sb_publishable_k" };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe("Supabase email codes", () => {
  it("asks Supabase to email a code with the publishable key", async () => {
    const f = fakeFetch(() => json(200, {}));
    await supabaseEmailCodes(config, f.impl).sendCode("josh@example.com");
    expect(f.calls[0]!.url).toBe("https://abc.supabase.co/auth/v1/otp");
    expect((f.calls[0]!.init.headers as Record<string, string>).apikey).toBe("sb_publishable_k");
    expect(JSON.parse(String(f.calls[0]!.init.body))).toEqual({ email: "josh@example.com", create_user: true });
  });

  it("reports Supabase's rate limit and other refusals", async () => {
    const limited = supabaseEmailCodes(config, fakeFetch(() => json(429, { error_code: "over_email_send_rate_limit" })).impl);
    await expect(limited.sendCode("josh@example.com")).rejects.toMatchObject({ kind: "rate_limited" });
    const broken = supabaseEmailCodes(config, fakeFetch(() => json(500, { msg: "smtp" })).impl);
    await expect(broken.sendCode("josh@example.com")).rejects.toBeInstanceOf(EmailCodeError);
  });

  it("accepts a right code for the same email, then signs that Supabase session out", async () => {
    const f = fakeFetch((url) =>
      url.endsWith("/verify") ? json(200, { access_token: "at", user: { email: "Josh@Example.com" } }) : json(200, {}),
    );
    expect(await supabaseEmailCodes(config, f.impl).verifyCode("josh@example.com", "123456")).toBe(true);
    expect(JSON.parse(String(f.calls[0]!.init.body))).toEqual({ type: "email", email: "josh@example.com", token: "123456" });
    expect(f.calls[1]!.url).toMatch(/\/auth\/v1\/logout/);
    expect((f.calls[1]!.init.headers as Record<string, string>).Authorization).toBe("Bearer at");
  });

  it("refuses a wrong or expired code, and a session for another email", async () => {
    const wrong = supabaseEmailCodes(config, fakeFetch(() => json(403, { error_code: "otp_expired" })).impl);
    expect(await wrong.verifyCode("josh@example.com", "000000")).toBe(false);
    const other = supabaseEmailCodes(config, fakeFetch(() => json(200, { access_token: "at", user: { email: "ryan@example.com" } })).impl);
    expect(await other.verifyCode("josh@example.com", "123456")).toBe(false);
    const down = supabaseEmailCodes(config, fakeFetch(() => json(503, {})).impl);
    await expect(down.verifyCode("josh@example.com", "123456")).rejects.toMatchObject({ kind: "unavailable" });
  });
});
