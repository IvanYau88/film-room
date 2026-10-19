import { createAnthropicClient } from "./anthropic";
import { createMockClient } from "./mock";
import { createOpenRouterClient } from "./openrouter";
import { LlmConfigError, type Env, type LlmClient } from "./types";

export type { LlmClient, GenerateRequest } from "./types";
export { LlmConfigError } from "./types";

/**
 * Picks the provider from LLM_PROVIDER. Adding a provider means adding a file
 * that returns an LlmClient and one case here.
 */
export function createLlmClient(env: Env = process.env): LlmClient {
  const provider = (env.LLM_PROVIDER || "openrouter").toLowerCase();
  switch (provider) {
    case "openrouter":
      return createOpenRouterClient(env);
    case "anthropic":
      return createAnthropicClient(env);
    case "mock":
      return createMockClient();
    default:
      throw new LlmConfigError(`Unknown LLM_PROVIDER "${provider}". Use "openrouter", "anthropic" or "mock".`);
  }
}

let shared: LlmClient | undefined;

export function getLlm(): LlmClient {
  shared ??= createLlmClient();
  return shared;
}
