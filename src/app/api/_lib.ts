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

export type Ctx<P extends string = "id"> = { params: Promise<Record<P, string>> };

export async function parseBody<T>(req: Request, schema: ZodType<T>): Promise<T> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new HttpError(400, "Request body must be JSON");
  }
  return schema.parse(body);
}

function isPgError(error: unknown, code: string): boolean {
  const e = error as { code?: string; cause?: { code?: string } };
  return e?.code === code || e?.cause?.code === code;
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
      console.error(error);
      return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
    }
  };
}
