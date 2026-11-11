import { createHash, timingSafeEqual } from "node:crypto";

/** The bearer token in an Authorization header, or null when it is missing or not a Bearer one. */
export function bearerToken(header: string | null): string | null {
  const match = /^Bearer +(\S+)$/i.exec(header?.trim() ?? "");
  return match?.[1] ?? null;
}

/**
 * Whether the request's Authorization header carries `expected`. Both sides are hashed first, so the
 * comparison takes the same time whatever the lengths or the point where they differ.
 */
export function helperTokenMatches(expected: string, authorization: string | null): boolean {
  const given = bearerToken(authorization);
  if (given === null) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(expected), digest(given));
}
