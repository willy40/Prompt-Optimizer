import * as path from 'node:path';
import { createPromptOptimizer } from '../../src/optimizer';
import type { OptimizerConfig, OptimizerDeps } from '../../src/optimizer';

export const KEY = 'fake-key-1234567890';
export const ENDPOINT = 'https://example.invalid/openai/chat/completions?api-version=1';
export const DEFAULT_PROMPT = path.join(__dirname, '../../prompts/default-optimizer-prompt.md');
export const PROMPT = 'popraw mi ten błąd w parserze';

export function config(overrides: Partial<OptimizerConfig> = {}): OptimizerConfig {
  return {
    enabled: true,
    skipMaxLength: 5,
    brevityRule: 'Krótko.',
    systemPromptPath: '.vscode/optimizer-prompt.md',
    endpoint: ENDPOINT,
    deployment: 'gpt-test',
    timeoutMs: 5000,
    ...overrides,
  };
}

export interface Call {
  url: string;
  init: RequestInit;
}

export function reply(content: unknown): Response {
  return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
}

export interface Setup {
  config?: Partial<OptimizerConfig>;
  deps?: Partial<OptimizerDeps>;
  respond?: (init: RequestInit) => Response | Promise<Response>;
}

export function setup({ config: overrides, deps, respond = () => reply('przepisany') }: Setup = {}) {
  const calls: Call[] = [];
  const optimizer = createPromptOptimizer({
    getConfig: () => config(overrides),
    keyStore: { get: async () => KEY, set: async () => {}, clear: async () => {} },
    getWorkspaceRoot: () => undefined,
    defaultPromptPath: DEFAULT_PROMPT,
    env: {},
    fetch: async (input, init = {}) => {
      calls.push({ url: String(input), init });
      return respond(init);
    },
    ...deps,
  });
  const run = (prompt = PROMPT, signal = new AbortController().signal) => optimizer.optimize(prompt, signal);
  return { calls, run };
}

export function messages(call: Call | undefined): { role: string; content: string }[] {
  return JSON.parse(String(call?.init.body)).messages;
}
