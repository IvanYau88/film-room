import { z } from "zod";
import { LlmConfigError, type Env, type GenerateRequest, type LlmClient } from "./types";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const DEFAULT_OPENROUTER_MODEL = "openai/gpt-oss-120b:free";
export const OPENROUTER_TIMEOUT_MS = 20_000;

interface ChatCompletion {
  choices?: Array<{ message?: { content?: string | null } }>;
  error?: { message?: string };
}

/** Models sometimes wrap JSON in a markdown fence even when asked not to. */
function stripFence(text: string): string {
  return text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
}

/** OpenRouter speaks the OpenAI chat completions protocol, so plain fetch is enough. */
export function createOpenRouterClient(
  env: Env = process.env,
  fetchImpl: typeof fetch = fetch,
): LlmClient {
  if (!env.OPENROUTER_API_KEY) {
    throw new LlmConfigError("OPENROUTER_API_KEY is not set. Add it to your environment to use the voice agent and summaries.");
  }
  const apiKey = env.OPENROUTER_API_KEY;
  const model = env.LLM_MODEL || DEFAULT_OPENROUTER_MODEL;

  return {
    model,
    async generate<T>(request: GenerateRequest<T>): Promise<T> {
      const jsonSchema = z.toJSONSchema(request.schema) as Record<string, unknown>;
      delete jsonSchema.$schema;
      const res = await fetchImpl(`${OPENROUTER_BASE_URL}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          max_tokens: request.maxTokens ?? 4096,
          messages: [
            { role: "system", content: request.system },
            { role: "user", content: request.prompt },
          ],
          response_format: {
            type: "json_schema",
            json_schema: { name: request.task, strict: true, schema: jsonSchema },
          },
        }),
        signal: AbortSignal.timeout(OPENROUTER_TIMEOUT_MS),
      });

      const body = (await res.json().catch(() => ({}))) as ChatCompletion;
      if (!res.ok) throw new Error(`${request.task}: OpenRouter request failed (${res.status}) ${body.error?.message ?? ""}`.trim());
      const content = body.choices?.[0]?.message?.content;
      if (!content) throw new Error(`${request.task}: OpenRouter returned no content`);

      let json: unknown;
      try {
        json = JSON.parse(stripFence(content));
      } catch {
        throw new Error(`${request.task}: the model did not return valid JSON`);
      }
      return request.schema.parse(json);
    },
  };
}
