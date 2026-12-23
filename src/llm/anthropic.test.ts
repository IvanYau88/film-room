import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createAnthropicClient, DEFAULT_ANTHROPIC_MODEL } from "./anthropic";

const request = { task: "clip_draft", system: "s", prompt: "p", schema: z.object({ summary: z.string(), start: z.number().int() }) };

/** Answers every API call with this message; returns the bodies that were sent. */
function answer(stop_reason: string, content: unknown[]) {
  const sent: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: unknown, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return Response.json({ id: "msg_1", type: "message", role: "assistant", model: DEFAULT_ANTHROPIC_MODEL, content, stop_reason, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } });
    }),
  );
  return sent;
}
const generate = () => createAnthropicClient({ ANTHROPIC_API_KEY: "test" }).generate(request);

afterEach(() => vi.unstubAllGlobals());

describe("createAnthropicClient", () => {
  it("asks for schema output and returns the text after the thinking block", async () => {
    const sent = answer("end_turn", [
      { type: "thinking", thinking: "", signature: "x" },
      { type: "text", text: '{"summary":"Late swing","start":3}' },
    ]);
    expect(await generate()).toEqual({ summary: "Late swing", start: 3 });
    // Opus 5.6 refuses a request that sets sampling, turns thinking off or gives it a budget.
    expect(Object.keys(sent[0]!).sort()).toEqual(["max_tokens", "messages", "model", "output_config", "system"]);
    expect(sent[0]).toMatchObject({ model: "claude-opus-5-6", output_config: { effort: "low", format: { type: "json_schema" } } });
  });

  it.each(["schema_enforcement_failed", "max_tokens", "refusal"])("never uses an answer that ended with %s, and says why", async (reason) => {
    answer(reason, [{ type: "text", text: '{"summary":"Late swing","start":3}' }]);
    await expect(generate()).rejects.toThrow(`clip_draft: the model stopped before a full answer (${reason})`);
    answer(reason, [{ type: "text", text: '{"summary":"Late' }]);
    await expect(generate()).rejects.toThrow(reason);
    answer(reason, []);
    await expect(generate()).rejects.toThrow(reason);
  });

  it("rejects an answer that does not fit the schema or has no text", async () => {
    answer("end_turn", [{ type: "text", text: '{"summary":"Late swing","start":"three"}' }]);
    await expect(generate()).rejects.toThrow(/structured output/);
    answer("end_turn", []);
    await expect(generate()).rejects.toThrow(/no structured output/);
  });
});
