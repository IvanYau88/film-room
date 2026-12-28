import { NextResponse } from "next/server";
import { ZodError, type ZodType } from "zod";
import { LlmConfigError } from "@/llm";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Route ids are uuids; anything else is a 404 rather than a database error. */
export const isUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

export type Ctx<P extends string = "id"> = { params: Promise<Record<P, string>> };

/**
 * ?from and ?to of a request in YouTube seconds, at most `maxSec` apart. A missing one is an error rather than
 * 0, so a request cut short never reads the film from its start. Compared as `from + maxSec`, the sum the panels
 * do, because `to - from` can round to just over `maxSec`.
 */
export function secondsWindow(req: Request, maxSec: number): { from: number; to: number } {
  const url = new URL(req.url);
  const from = Number(url.searchParams.get("from") ?? NaN);
  const to = Number(url.searchParams.get("to") ?? NaN);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from || to > from + maxSec) {
    throw new HttpError(400, `from and to must be seconds, at most ${maxSec} apart`);
  }
  return { from, to };
}

export async function parseBody<T>(req: Request, schema: ZodType<T>): Promise<T> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new HttpError(400, "Request body must be JSON");
  }
  return schema.parse(body);
}

/**
 * The raw request body, refused with 413 past `maxBytes` (before reading it when Content-Length says
 * so, and as soon as a streamed body grows past it).
 */
export async function readBody(req: Request, maxBytes: number, what: string): Promise<Buffer> {
  const tooLarge = () =>
    new HttpError(413, `${what} is over the ${(maxBytes / 1024 / 1024).toFixed(1)} MB one request can carry`);
  if (Number(req.headers.get("content-length")) > maxBytes) throw tooLarge();
  if (!req.body) return Buffer.alloc(0);
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = req.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw tooLarge();
    }
    parts.push(value);
  }
  return Buffer.concat(parts);
}

/** A Postgres error with `code`, optionally on `constraint` (also when wrapped by Drizzle). */
export function isPgError(error: unknown, code: string, constraint?: string): boolean {
  type PgError = { code?: string; constraint?: string };
  const e = error as PgError & { cause?: PgError };
  const pg = e?.code === code ? e : e?.cause?.code === code ? e.cause : null;
  return pg !== null && (constraint === undefined || pg.constraint === constraint);
}

/** Wraps a route handler so thrown errors become tidy JSON responses. */
export function route<A extends unknown[]>(handler: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await handler(...args);
    } catch (error) {
      if (error instanceof HttpError) return NextResponse.json({ error: error.message }, { status: error.status });
      if (error instanceof ZodError) {
        const issue = error.issues[0];
        const where = issue?.path.length ? `${issue.path.join(".")}: ` : "";
        return NextResponse.json({ error: `${where}${issue?.message ?? "Invalid request"}` }, { status: 400 });
      }
      if (error instanceof LlmConfigError) return NextResponse.json({ error: error.message }, { status: 503 });
      if (isPgError(error, "23505")) return NextResponse.json({ error: "That already exists" }, { status: 409 });
      if (isPgError(error, "23503")) return NextResponse.json({ error: "Refers to something that does not exist" }, { status: 400 });
      if (isPgError(error, "22P02")) {
        // Nearly always an id in the address that is not a uuid, but a broken query says the same: keep it in the log.
        console.error(error);
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
      console.error(error);
      return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
    }
  };
}
