import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { LlmConfigError, type Env, type GenerateRequest, type LlmClient } from "./types";

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-6";
type Effort = "low" | "medium" | "high" | "xhigh" | "max";
const EFFORTS: readonly string[] = ["low", "medium", "high", "xhigh", "max"];

export function createAnthropicClient(env: Env = process.env): LlmClient {
  if (!env.ANTHROPIC_API_KEY) {
    throw new LlmConfigError("ANTHROPIC_API_KEY is not set. Add it to your environment to use the voice agent and summaries.");
  }
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const model = env.LLM_MODEL || DEFAULT_ANTHROPIC_MODEL;
  const effort = (EFFORTS.includes(env.LLM_EFFORT ?? "") ? env.LLM_EFFORT : "low") as Effort;

  return {
    model,
    async generate<T>(request: GenerateRequest<T>): Promise<T> {
      const format = zodOutputFormat(request.schema);
      const response = await client.messages.create({
        model,
        max_tokens: request.maxTokens ?? 4096,
        system: request.system,
        messages: [{ role: "user", content: request.prompt }],
        output_config: { effort, format },
      });
      // Any other ending (a refusal, the token limit, schema_enforcement_failed) can carry JSON that is cut short or wrong.
      if (response.stop_reason !== "end_turn") {
        throw new Error(`${request.task}: the model stopped before a full answer (${response.stop_reason})`);
      }
      const text = response.content.findLast((block) => block.type === "text");
      if (!text) throw new Error(`${request.task}: the model returned no structured output`);
      return format.parse(text.text);
    },
  };
}
