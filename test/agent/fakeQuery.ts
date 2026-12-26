import type { Options, PermissionMode, PermissionResult, query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { createAgentSession, type AgentSessionDeps } from '../../src/agent';
import type { AgentEvent, PermissionBroker } from '../../src/types';

type Item = { value: unknown } | { error: Error } | { done: true };

export class FakeQuery implements AsyncIterable<unknown> {
  readonly prompts: SDKUserMessage[] = [];
  readonly models: (string | undefined)[] = [];
  interrupts = 0;
  readonly modes: PermissionMode[] = [];
  /** Overrides how `setPermissionMode` answers. */
  answerMode: (mode: PermissionMode) => Promise<{ mode: PermissionMode } | undefined> = async (mode) => ({ mode });
  closed = false;
  private readonly items: Item[] = [];
  private wake: (() => void) | undefined;

  constructor(prompt: AsyncIterable<SDKUserMessage>, readonly options: Options) {
    void (async () => {
      for await (const message of prompt) this.prompts.push(message);
    })();
  }

  /** Delivers SDK-shaped messages; only the fields the session reads are given. */
  emit(...messages: object[]): void {
    for (const value of messages) this.items.push({ value });
    this.wake?.();
  }

  die(error?: Error): void {
    this.items.push(error ? { error } : { done: true });
    this.wake?.();
  }

  async interrupt() {
    this.interrupts++;
    return { still_queued: [] };
  }

  async setModel(model?: string) {
    this.models.push(model);
  }

  setPermissionMode(mode: PermissionMode) {
    this.modes.push(mode);
    return this.answerMode(mode);
  }

  /** Undefined means that the CLI does not know the request. */
  usage: object | undefined;

  async usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET() {
    if (!this.usage) throw new Error('unknown request');
    return this.usage;
  }

  close() {
    this.closed = true;
  }

  commands: object[] = [];
  commandsFailure: Error | undefined;

  async supportedCommands() {
    if (this.commandsFailure) throw this.commandsFailure;
    return this.commands;
  }

  mcpStatuses: object[] = [];
  mcpFailure: Error | undefined;
  readonly mcpCalls: unknown[][] = [];

  async mcpServerStatus() {
    return this.mcpStatuses;
  }

  async toggleMcpServer(name: string, enabled: boolean) {
    this.mcpCalls.push(['toggle', name, enabled]);
    if (this.mcpFailure) throw this.mcpFailure;
  }

  async reconnectMcpServer(name: string) {
    this.mcpCalls.push(['reconnect', name]);
    if (this.mcpFailure) throw this.mcpFailure;
  }

  async *[Symbol.asyncIterator]() {
    for (;;) {
      const item = this.items.shift();
      if (!item) {
        await new Promise<void>((resolve) => (this.wake = resolve));
      } else if ('value' in item) {
        yield item.value;
      } else if ('error' in item) {
        throw item.error;
      } else {
        return;
      }
    }
  }

  askPermission(extra: object = {}, signal = new AbortController().signal): Promise<PermissionResult | null> {
    const options = { signal, toolUseID: 't1', requestId: 'r1', ...extra };
    return this.options.canUseTool!('Bash', { command: 'ls' }, options);
  }
}

export const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

export function setup(extra: Partial<AgentSessionDeps> = {}) {
  const queries: FakeQuery[] = [];
  const events: AgentEvent[] = [];
  const fake = ({ prompt, options }: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => {
    const created = new FakeQuery(prompt, options);
    queries.push(created);
    return created;
  };
  const broker: PermissionBroker = { request: async () => 'allow' };
  const session = createAgentSession({
    cwd: 'C:/work',
    model: 'sonnet',
    broker,
    env: {},
    query: fake as unknown as typeof query,
    ...extra,
  });
  session.onEvent((event) => events.push(event));

  /** Starts a turn and waits until the fake query has received the prompt. */
  async function begin(prompt = 'hi') {
    const done = session.send(prompt);
    await tick();
    return { done, query: queries.at(-1)! };
  }

  return { session, queries, events, begin };
}

export const init = (model = 'claude-sonnet-x', sessionId = 's1') => ({
  type: 'system',
  subtype: 'init',
  model,
  session_id: sessionId,
});

export const success = (extra: object = {}) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: '',
  ...extra,
});

export const messageStart = (id: string, parent: string | null = null) => ({
  type: 'stream_event',
  parent_tool_use_id: parent,
  event: { type: 'message_start', message: { id } },
});

export const delta = (text: string, parent: string | null = null) => ({
  type: 'stream_event',
  parent_tool_use_id: parent,
  event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
});

export const assistant = (id: string, content: object[], extra: object = {}) => ({
  type: 'assistant',
  parent_tool_use_id: null,
  message: { id, content },
  ...extra,
});

export const text = (value: string) => ({ type: 'text', text: value });
