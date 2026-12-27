import type { AzureKeyStore, OptimizeOutcome, PromptOptimizer } from '../types';
import { requestRewrite } from './azure';
import { OptimizerError } from './errors';
import { keepMentions } from './mentions';
import { connectionHint, describeTarget, truncate, unusableAddress, type Target } from './report';
import { skipReason } from './skip';
import { loadSystemPrompt } from './systemPrompt';

export interface OptimizerConfig {
  enabled: boolean;
  skipMaxLength: number;
  brevityRule: string;
  /** Workspace-relative. */
  systemPromptPath: string;
  /** File name in `.vscode/prompts`; absent means the default behaviour. */
  preset?: string;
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
  async function rewrite(
    prompt: string,
    config: OptimizerConfig,
    signal: AbortSignal,
    called: (target: Target) => void,
  ): Promise<string> {
    const env = deps.env ?? process.env;
    const configured = config.endpoint.trim();
    const endpoint = configured || env.OPENAI_ENDPOINT?.trim();
    if (!endpoint) {
      throw new OptimizerError(
        'Brak adresu usługi optymalizacji. Ustaw promptOptimizer.azure.endpoint lub zmienną OPENAI_ENDPOINT.',
      );
    }
    const source = configured ? 'ustawienie promptOptimizer.azure.endpoint' : 'zmienna OPENAI_ENDPOINT';
    const url = URL.canParse(endpoint) ? new URL(endpoint) : undefined;
    if (url?.protocol !== 'https:' && url?.protocol !== 'http:') {
      throw new OptimizerError(unusableAddress(config.deployment, source));
    }
    const apiKey = await deps.keyStore.get();
    if (!apiKey) {
      throw new OptimizerError('Brak klucza API usługi optymalizacji. Użyj polecenia "Set OPENAI_API_KEY" lub ustaw OPENAI_API_KEY.');
    }
    const target = describeTarget(url, apiKey, config.deployment, source);
    called(target);
    try {
      const systemPrompt = await loadSystemPrompt({
        preset: config.preset,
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
        target,
      });
    } catch (error) {
      if (error instanceof OptimizerError) throw error;
      // Network and header errors can quote the request, the key included.
      const detail = describe(error);
      const lines = [`Błąd połączenia z usługą optymalizacji: ${target.clean(detail)}`, connectionHint(detail), target.lines];
      throw new OptimizerError(lines.filter(Boolean).join('\n'));
    }
  }

  return {
    async optimize(prompt, signal): Promise<OptimizeOutcome> {
      try {
        const config = deps.getConfig();
        const reason = skipReason(prompt, config.enabled, config.skipMaxLength);
        if (reason) return { kind: 'skipped', reason };
        if (signal.aborted) return { kind: 'failed', error: ABORTED };

        let target: Target | undefined;
        const text = await withDeadline(
          config.timeoutMs,
          signal,
          (inner) => rewrite(prompt.trim(), config, inner, (called) => (target = called)),
          () => target?.lines,
        );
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
  /** What was being called, for the timeout message. */
  called: () => string | undefined,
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
  const timer = setTimeout(() => {
    const lines = [`Przekroczono limit czasu usługi optymalizacji (${timeoutMs} ms).`, called()];
    stop(lines.filter(Boolean).join('\n'));
  }, timeoutMs);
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
