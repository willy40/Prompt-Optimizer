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
  /** SecretStorage first, then AZURE_OPENAI_KEY. */
  get(): Promise<string | undefined>;
  set(key: string): Promise<void>;
  clear(): Promise<void>;
}
