import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createLlmClient } from "./index";
import { DEFAULT_OPENROUTER_MODEL, OPENROUTER_BASE_URL, createOpenRouterClient } from "./openrouter";
import { LlmConfigError } from "./types";

const schema = z.object({ tag: z.enum(["positive", "negative"]), summary: z.string() });
const request = { task: "clip_draft", system: "sys", prompt: "hello", schema };

const completion = (content: string | null) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });

describe("createOpenRouterClient", () => {
  it("sends an OpenAI-compatible structured-output request and returns the validated answer", async () => {
    const fetchMock = vi.fn().mockResolvedValue(completion('{"tag":"positive","summary":"Nice cut."}'));
    const client = createOpenRouterClient({ OPENROUTER_API_KEY: "sk-test" }, fetchMock);

    await expect(client.generate(request)).resolves.toEqual({ tag: "positive", summary: "Nice cut." });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${OPENROUTER_BASE_URL}/chat/completions`);
    expect(init.headers.Authorization).toBe("Bearer sk-test");
    const body = JSON.parse(init.body);
    expect(body.model).toBe(DEFAULT_OPENROUTER_MODEL);
    expect(body.messages).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "hello" },
    ]);
    expect(body.response_format.json_schema).toMatchObject({ name: "clip_draft", strict: true });
    expect(body.response_format.json_schema.schema.properties.tag.enum).toEqual(["positive", "negative"]);
    expect(body.response_format.json_schema.schema.$schema).toBeUndefined();
  });

  it("uses LLM_MODEL when set and exposes it", () => {
    const client = createOpenRouterClient({ OPENROUTER_API_KEY: "k", LLM_MODEL: "anthropic/claude-sonnet-5-5" }, vi.fn());
    expect(client.model).toBe("anthropic/claude-sonnet-5-5");
  });

  it("accepts JSON wrapped in a markdown fence", async () => {
    const fetchMock = vi.fn().mockResolvedValue(completion('```json\n{"tag":"negative","summary":"Late."}\n```'));
    const client = createOpenRouterClient({ OPENROUTER_API_KEY: "k" }, fetchMock);
    await expect(client.generate(request)).resolves.toEqual({ tag: "negative", summary: "Late." });
  });

  it("fails clearly without an API key", () => {
    expect(() => createOpenRouterClient({}, vi.fn())).toThrow(LlmConfigError);
    expect(() => createOpenRouterClient({}, vi.fn())).toThrow(/OPENROUTER_API_KEY/);
  });

  it("reports a non-200 response with the provider's message", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ error: { message: "rate limited" } }), { status: 429 }));
    const client = createOpenRouterClient({ OPENROUTER_API_KEY: "k" }, fetchMock);
    await expect(client.generate(request)).rejects.toThrow(/429.*rate limited/);
  });

  it("rejects empty, non-JSON, and schema-violating answers", async () => {
    const client = (content: string | null) =>
      createOpenRouterClient({ OPENROUTER_API_KEY: "k" }, vi.fn().mockResolvedValue(completion(content)));
    await expect(client(null).generate(request)).rejects.toThrow(/no content/);
    await expect(client("not json").generate(request)).rejects.toThrow(/valid JSON/);
    await expect(client('{"tag":"meh","summary":"x"}').generate(request)).rejects.toThrow();
  });
});

describe("createLlmClient provider selection", () => {
  it("defaults to OpenRouter", () => {
    expect(createLlmClient({ OPENROUTER_API_KEY: "k" }).model).toBe(DEFAULT_OPENROUTER_MODEL);
    expect(() => createLlmClient({})).toThrow(/OPENROUTER_API_KEY/);
  });

  it("keeps Anthropic and the offline mock as alternatives", () => {
    expect(createLlmClient({ LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "k" }).model).toBe("claude-opus-5-5");
    expect(createLlmClient({ LLM_PROVIDER: "mock" }).model).toBe("mock");
  });

  it("rejects unknown providers", () => {
    expect(() => createLlmClient({ LLM_PROVIDER: "nope" })).toThrow(/Unknown LLM_PROVIDER/);
  });
});
