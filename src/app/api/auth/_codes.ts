import { EmailCodeError } from "@/auth/email-codes";
import { HttpError } from "../_lib";

/** Supabase's own refusals, as responses the sign-in form can show. */
export async function withEmailCodes<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof EmailCodeError) throw new HttpError(error.kind === "rate_limited" ? 429 : 503, error.message);
    throw error;
  }
}
