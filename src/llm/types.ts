import type { z } from "zod";

export interface GenerateRequest<T> {
  /** Identifies the task; also lets the offline mock provider answer it. */
  task: string;
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
  maxTokens?: number;
}

/** The only LLM surface the agent and summaries depend on. Mock it in tests. */
export interface LlmClient {
  readonly model: string;
  generate<T>(request: GenerateRequest<T>): Promise<T>;
}

export type Env = Record<string, string | undefined>;

export class LlmConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmConfigError";
  }
}
