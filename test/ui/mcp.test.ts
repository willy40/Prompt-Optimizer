import { noFiles } from './noFiles';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Options, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { createAgentSession } from '../../src/agent';
import { ChatController } from '../../src/panel/controller';
import { MCP_MAX_POLLS } from '../../src/panel/mcp';
import { parseWebviewMessage } from '../../src/panel/validate';
import { isMcpPanelCommand } from '../../src/shared/slash';
import type { AgentSession, HostMessage, McpServer, WebviewMessage } from '../../src/types';
import { serverDetails } from '../../src/webview/format';
import { FakeQuery } from '../agent/fakeQuery';

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const wait = (ms = 30) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const tiny: McpServer = { name: 'tiny', status: 'connected', scope: 'project', toolCount: 2 };
const broken: McpServer = { name: 'broken', status: 'failed', error: 'Connection closed' };

function setup(extra: { createSession?: () => AgentSession } = {}) {
  const calls: unknown[][] = [];
  const optimized: string[] = [];
  const sent: string[] = [];
  const state = {
    servers: [tiny, broken] as McpServer[],
    reads: 0,
    readError: undefined as Error | undefined,
    actionError: undefined as Error | undefined,
    gate: Promise.resolve(),
  };
  const run = async (...call: unknown[]) => {
    calls.push(call);
    await state.gate;
    if (state.actionError) throw state.actionError;
  };
  const session: AgentSession = {
    send: (prompt) => {
      sent.push(prompt);
      return new Promise<void>(() => {});
    },
    interrupt: async () => {},
    reset: async () => {},
    setModel: async () => {},
    setPermissionMode: async (mode) => mode,
    getUsage: async () => undefined,
    getMetrics: () => ({ costUsd: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }),
    getCommands: async () => [],
    getMcpServers: async () => {
      state.reads++;
      if (state.readError) throw state.readError;
      return state.servers;
    },
    toggleMcpServer: (name, enabled) => run('toggle', name, enabled),
    reconnectMcpServer: (name) => run('reconnect', name),
    listConversations: async () => [],
    loadConversation: async () => {
      throw new Error('not used');
    },
    onEvent: () => () => {},
    dispose: () => {},
  };
  const controller = new ChatController({
    files: noFiles,
    optimizer: {
      optimize: async (prompt) => {
        optimized.push(prompt);
        return { kind: 'skipped', reason: 'slash' };
      },
    },
    createSession: extra.createSession ?? (() => session),
    initialModel: 'sonnet',
    getAutoSend: () => false,
    getOptimizerEnabled: () => true,
    setOptimizerEnabled: async () => {},
    getEditorContext: () => undefined,
    getContextEnabled: () => false,
    setContextEnabled: async () => {},
    mcpPollMs: 1,
  });
  const messages: HostMessage[] = [];
  const post = (message: HostMessage) => messages.push(message);
  const detach = controller.attach(post);
  const send = async (message: WebviewMessage) => {
    void controller.handle(message);
    await tick();
    await tick();
  };
  const cards = () => messages.filter((m): m is Extract<HostMessage, { type: 'mcp' }> => m.type === 'mcp');
  const card = () => cards().at(-1)?.card;
  const open = () => send({ type: 'submit', text: ' /mcp ' });
  return { controller, state, calls, optimized, sent, messages, post, detach, send, cards, card, open };
}

describe('/mcp card', () => {
  it('opens for a bare /mcp only, without the optimizer or Claude', async () => {
    assert.equal(isMcpPanelCommand('/mcp x'), false);
    assert.equal(isMcpPanelCommand('/mcpx'), false);
    const t = setup();
    await t.open();
    assert.deepEqual(t.card(), { servers: [tiny, broken], busy: false });
    assert.equal(t.cards()[0]!.card!.busy, true);
    assert.deepEqual([t.optimized, t.sent], [[], []]);
    await t.send({ type: 'submit', text: '/mcp list' });
    assert.deepEqual(t.sent, ['/mcp list']);
    // Also while Claude is answering.
    await t.send({ type: 'mcp_close' });
    await t.open();
    assert.equal(t.card()?.servers?.length, 2);
    assert.deepEqual(t.sent, ['/mcp list']);
  });

  it('toggles and reconnects, with the buttons busy meanwhile', async () => {
    const t = setup();
    await t.open();
    let release!: () => void;
    t.state.gate = new Promise<void>((resolve) => (release = resolve));
    await t.send({ type: 'mcp_toggle', name: 'tiny', enabled: false });
    assert.equal(t.card()?.busy, true);
    await t.send({ type: 'mcp_reconnect', name: 'broken' });
    assert.equal(t.calls.length, 1);
    t.state.servers = [{ name: 'tiny', status: 'disabled' }, broken];
    release();
    await wait();
    assert.equal(t.card()?.busy, false);
    assert.equal(t.card()?.servers?.[0]?.status, 'disabled');
    await t.send({ type: 'mcp_reconnect', name: 'broken' });
    assert.deepEqual(t.calls, [['toggle', 'tiny', false], ['reconnect', 'broken']]);
  });

  it('shows a failed action on its row until the next one, and a failed read on the card', async () => {
    const t = setup();
    await t.open();
    t.state.actionError = new Error('nope');
    await t.send({ type: 'mcp_reconnect', name: 'broken' });
    assert.equal(t.card()?.servers?.[1]?.actionError, 'Nie udało się połączyć ponownie. (nope)');
    assert.equal(t.card()?.servers?.[0]?.actionError, undefined);
    assert.equal(t.state.reads, 2);
    await t.send({ type: 'mcp_refresh' });
    assert.equal(t.card()?.servers?.[1]?.actionError, undefined);
    t.state.readError = new Error('dead');
    await t.send({ type: 'mcp_refresh' });
    assert.equal(t.card()?.error, 'Nie udało się odczytać serwerów MCP. (dead)');
    assert.equal(t.card()?.servers?.length, 2);
  });

  it('reports that no session can be made', async () => {
    const t = setup({
      createSession: () => {
        throw new Error('Otwórz folder.');
      },
    });
    await t.open();
    assert.equal(t.card()?.error, 'Nie udało się odczytać serwerów MCP. (Otwórz folder.)');
  });

  it('re-reads while a server connects, until settled or the limit', async () => {
    const t = setup();
    t.state.servers = [{ name: 'tiny', status: 'pending' }];
    await t.open();
    // Not a fixed delay: with precise timers (Linux) 30 ms is enough to use up all polls.
    for (let i = 0; i < 500 && t.state.reads < 2; i++) await wait(1);
    assert.ok(t.state.reads > 1);
    t.state.servers = [tiny];
    for (let i = 0; i < 500 && t.card()?.servers?.[0]?.status !== 'connected'; i++) await wait(1);
    const settled = t.state.reads;
    await wait();
    assert.equal(t.state.reads, settled);
    assert.equal(t.card()?.servers?.[0]?.status, 'connected');

    t.state.servers = [{ name: 'tiny', status: 'pending' }];
    t.state.reads = 0;
    await t.send({ type: 'mcp_refresh' });
    // Timers can be slow on a busy machine, so wait for the limit and then check that it holds.
    for (let i = 0; i < 500 && t.state.reads <= MCP_MAX_POLLS; i++) await wait(10);
    await wait(100);
    assert.equal(t.state.reads, MCP_MAX_POLLS + 1);
    await t.send({ type: 'mcp_close' });
  });

  it('stops re-reading on close, reset, detach and dispose', async () => {
    const stops: ((t: ReturnType<typeof setup>) => unknown)[] = [
      (t) => t.send({ type: 'mcp_close' }),
      (t) => t.controller.newConversation(),
      (t) => t.detach(),
      (t) => t.controller.dispose(),
    ];
    for (const stop of stops) {
      const t = setup();
      t.state.servers = [{ name: 'tiny', status: 'pending' }];
      await t.open();
      await stop(t);
      const reads = t.state.reads;
      await wait(10);
      assert.equal(t.state.reads, reads);
    }
  });

  it('closes on New Conversation and ignores a late answer', async () => {
    const t = setup();
    await t.open();
    let release!: () => void;
    t.state.gate = new Promise<void>((resolve) => (release = resolve));
    await t.send({ type: 'mcp_toggle', name: 'tiny', enabled: false });
    await t.controller.newConversation();
    const count = t.cards().length;
    assert.equal(t.card(), undefined);
    release();
    await wait(10);
    assert.equal(t.cards().length, count);
  });

  it('comes back once when the view is recreated, and resumes re-reading', async () => {
    const t = setup();
    t.state.servers = [{ name: 'tiny', status: 'pending' }];
    await t.open();
    t.detach();
    t.messages.length = 0;
    t.controller.attach(t.post);
    // Counted before any await: the view gets its card at once, and a re-read may post again later.
    void t.controller.handle({ type: 'ready' });
    assert.equal(t.cards().length, 1);
    const reads = t.state.reads;
    await wait(10);
    assert.ok(t.state.reads > reads);
    await t.send({ type: 'mcp_close' });
  });

  it('accepts only names that the host listed', async () => {
    const t = setup();
    await t.send({ type: 'mcp_toggle', name: 'tiny', enabled: false });
    await t.open();
    await t.send({ type: 'mcp_toggle', name: 'other', enabled: false });
    await t.send({ type: 'mcp_reconnect', name: '__proto__' });
    assert.deepEqual(t.calls, []);
  });

  it('never posts the configuration of a server', async () => {
    let query!: FakeQuery;
    const session = createAgentSession({
      cwd: 'C:/work',
      model: 'sonnet',
      broker: { request: async () => 'deny' },
      env: {},
      query: (({ prompt, options }: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => {
        query = new FakeQuery(prompt, options);
        query.mcpStatuses = [
          {
            name: 'tiny',
            status: 'failed',
            error: 'boom SECRET-token-1234',
            config: { command: 'x', env: { TOKEN: 'SECRET-token-1234' } },
          },
        ];
        query.mcpFailure = new Error('SECRET-token-1234');
        return query;
      }) as never,
    });
    const t = setup({ createSession: () => session });
    await t.open();
    await t.send({ type: 'mcp_reconnect', name: 'tiny' });
    await wait(10);
    assert.match(t.card()!.servers![0]!.actionError!, /\*\*\*/);
    assert.doesNotMatch(JSON.stringify(t.messages), /SECRET/);
  });

  it('validates the card messages', () => {
    assert.deepEqual(parseWebviewMessage({ type: 'mcp_toggle', name: 'a', enabled: true, x: 1 }), {
      type: 'mcp_toggle',
      name: 'a',
      enabled: true,
    });
    assert.deepEqual(parseWebviewMessage({ type: 'mcp_reconnect', name: 'a' }), { type: 'mcp_reconnect', name: 'a' });
    assert.deepEqual(parseWebviewMessage({ type: 'mcp_close', x: 1 }), { type: 'mcp_close' });
    for (const bad of [
      { type: 'mcp_toggle', name: 'a', enabled: 'yes' },
      { type: 'mcp_toggle', enabled: true },
      { type: 'mcp_reconnect', name: 1 },
    ]) {
      assert.equal(parseWebviewMessage(bad), undefined);
    }
  });

  it('describes a server in Polish', () => {
    assert.equal(serverDetails(tiny), 'Źródło: projekt (.mcp.json) · Narzędzia: 2');
    assert.equal(serverDetails({ name: 'a', status: 'disabled', scope: 'constructor' }), 'Źródło: constructor');
    assert.equal(serverDetails({ name: 'a', status: 'pending' }), '');
  });
});
