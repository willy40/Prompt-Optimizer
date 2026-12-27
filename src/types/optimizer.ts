export type SkipReason = 'disabled' | 'short' | 'slash';

export type OptimizeOutcome =
  | { kind: 'skipped'; reason: SkipReason }
  | { kind: 'optimized'; text: string }
  | { kind: 'failed'; error: string };

export interface PromptOptimizer {
  /** Never rejects: errors, timeouts and aborts come back as `failed`. */
  optimize(prompt: string, signal: AbortSignal): Promise<OptimizeOutcome>;
}

export interface AzureKeyStore {
  /** SecretStorage first, then OPENAI_API_KEY. */
  get(): Promise<string | undefined>;
  set(key: string): Promise<void>;
  clear(): Promise<void>;
}

/** System prompts of the workspace, one file each in `.vscode/prompts`. */
export interface PromptPresets {
  /** File names with extension, sorted. Never rejects: no folder or an unreadable one gives an empty list. */
  list(): Promise<string[]>;
}
