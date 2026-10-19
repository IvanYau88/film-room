import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { LlmConfigError, type GenerateRequest, type LlmClient } from "./types";

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";
type Effort = "low" | "medium" | "high" | "xhigh" | "max";
const EFFORTS: readonly string[] = ["low", "medium", "high", "xhigh", "max"];

export function createAnthropicClient(env: NodeJS.ProcessEnv = process.env): LlmClient {
  if (!env.ANTHROPIC_API_KEY) {
    throw new LlmConfigError("ANTHROPIC_API_KEY is not set. Add it to your environment to use the voice agent and summaries.");
  }
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const model = env.LLM_MODEL || DEFAULT_ANTHROPIC_MODEL;
  const effort = (EFFORTS.includes(env.LLM_EFFORT ?? "") ? env.LLM_EFFORT : "low") as Effort;

  return {
    model,
    async generate<T>(request: GenerateRequest<T>): Promise<T> {
      const response = await client.messages.parse({
        model,
        max_tokens: request.maxTokens ?? 4096,
        system: request.system,
        messages: [{ role: "user", content: request.prompt }],
        output_config: { effort, format: zodOutputFormat(request.schema) },
      });
      if (response.stop_reason === "refusal") throw new Error(`${request.task}: the model declined this request`);
      if (response.parsed_output == null) throw new Error(`${request.task}: the model returned no structured output`);
      return response.parsed_output as T;
    },
  };
}
