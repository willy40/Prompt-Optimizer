import type { AzureKeyStore, OptimizeOutcome, PromptOptimizer } from '../types';
import { redact, requestRewrite, truncate } from './azure';
import { OptimizerError } from './errors';
import { keepMentions } from './mentions';
import { skipReason } from './skip';
import { loadSystemPrompt } from './systemPrompt';

export interface OptimizerConfig {
  enabled: boolean;
  skipMaxLength: number;
  brevityRule: string;
  /** Workspace-relative. */
  systemPromptPath: string;
  /** Setting value, may be empty. */
  endpoint: string;
  deployment: string;
  timeoutMs: number;
}

export interface OptimizerDeps {
  /** Read on every call. */
  getConfig(): OptimizerConfig;
  keyStore: AzureKeyStore;
  getWorkspaceRoot(): string | undefined;
  /** Absolute path of prompts/default-optimizer-prompt.md. */
  defaultPromptPath: string;
  /** Default: process.env. */
  env?: NodeJS.ProcessEnv;
  /** Default: global fetch. */
  fetch?: typeof globalThis.fetch;
}

const ABORTED = 'Anulowano optymalizację.';

export function createPromptOptimizer(deps: OptimizerDeps): PromptOptimizer {
  async function rewrite(prompt: string, config: OptimizerConfig, signal: AbortSignal): Promise<string> {
    const env = deps.env ?? process.env;
    const endpoint = config.endpoint.trim() || env.AZURE_OPENAI_ENDPOINT?.trim();
    if (!endpoint) {
      throw new OptimizerError(
        'Brak adresu Azure OpenAI. Ustaw promptOptimizer.azure.endpoint lub zmienną AZURE_OPENAI_ENDPOINT.',
      );
    }
    const apiKey = await deps.keyStore.get();
    if (!apiKey) {
      throw new OptimizerError('Brak klucza Azure API. Użyj polecenia "Set Azure API Key" lub ustaw AZURE_OPENAI_KEY.');
    }
    try {
      const systemPrompt = await loadSystemPrompt({
        systemPromptPath: config.systemPromptPath,
        workspaceRoot: deps.getWorkspaceRoot(),
        defaultPromptPath: deps.defaultPromptPath,
        brevityRule: config.brevityRule,
      });
      signal.throwIfAborted();
      return await requestRewrite(deps.fetch ?? globalThis.fetch, {
        endpoint,
        apiKey,
        deployment: config.deployment,
        systemPrompt,
        userPrompt: prompt,
        signal,
      });
    } catch (error) {
      if (error instanceof OptimizerError) throw error;
      // Network and header errors can quote the request, the key included.
      throw new OptimizerError(`Błąd połączenia z Azure OpenAI: ${truncate(redact(describe(error), apiKey))}`);
    }
  }

  return {
    async optimize(prompt, signal): Promise<OptimizeOutcome> {
      try {
        const config = deps.getConfig();
        const reason = skipReason(prompt, config.enabled, config.skipMaxLength);
        if (reason) return { kind: 'skipped', reason };
        if (signal.aborted) return { kind: 'failed', error: ABORTED };

        const text = await withDeadline(config.timeoutMs, signal, (inner) => rewrite(prompt.trim(), config, inner));
        return { kind: 'optimized', text: keepMentions(prompt, text) };
      } catch (error) {
        return {
          kind: 'failed',
          error: error instanceof OptimizerError ? error.message : `Błąd optymalizacji: ${truncate(describe(error))}`,
        };
      }
    },
  };
}

/**
 * Rejects on timeout or abort even if `run` ignores its signal, so this also
 * covers the response body, the key store and the prompt file.
 */
async function withDeadline<T>(
  timeoutMs: number,
  signal: AbortSignal,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let fail: (error: OptimizerError) => void = () => {};
  const deadline = new Promise<never>((_resolve, reject) => {
    fail = reject;
  });
  // Rejecting before aborting makes the race report this reason, not the fetch AbortError.
  const stop = (message: string): void => {
    fail(new OptimizerError(message));
    controller.abort();
  };
  const onAbort = (): void => stop(ABORTED);
  const timer = setTimeout(() => stop(`Przekroczono limit czasu Azure OpenAI (${timeoutMs} ms).`), timeoutMs);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await Promise.race([run(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

/** `fetch` hides the useful part ("ENOTFOUND ...") in `cause`. */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error ? `${error.message} (${error.cause.message})` : error.message;
}
