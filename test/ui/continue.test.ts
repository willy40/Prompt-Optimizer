import { noFiles } from './noFiles';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ChatController } from '../../src/panel/controller';
import { historyMessages } from '../../src/panel/history';
import type {
  AgentEvent,
  AgentSession,
  ConversationInfo,
  HistoryItem,
  HostMessage,
  LoadedConversation,
  PermissionMode,
  WebviewMessage,
} from '../../src/types';

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const settle = async () => {
  for (let i = 0; i < 5; i++) await tick();
};

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => (resolve = res));
  return { promise, resolve };
}

const HOUR = 3_600_000;
const items: ConversationInfo[] = [
  { id: 'elsewhere', title: 'Terminal', updatedAt: Date.now() },
  { id: 'mine', title: 'Panel', updatedAt: Date.now() - 5 * 60_000 },
  { id: 'old', title: 'Stara', updatedAt: Date.now() - 2 * HOUR },
];
const history = (id: string): HistoryItem[] => [
  { type: 'user', text: `pytanie ${id}` },
  { type: 'text', text: 'odpowiedź' },
];

interface Options {
  remembered?: string;
  enabled?: boolean;
  timeoutMs?: number;
  noFolder?: boolean;
}

function setup(options: Options = {}) {
  const memory = { value: options.remembered };
  const sent: string[] = [];
  const loads: string[] = [];
  const resumed: string[] = [];
  const state = {
    list: async (): Promise<ConversationInfo[]> => items,
    load: undefined as Promise<void> | undefined,
    loadError: undefined as Error | undefined,
    lists: 0,
    usageReads: 0,
    modes: [] as PermissionMode[],
  };
  let listener: (event: AgentEvent) => void = () => {};
  let report: (id: string) => void = () => {};
  let finish = () => {};
  const session: AgentSession = {
    send: (prompt) => {
      sent.push(`${resumed.at(-1) ?? 'new'}: ${prompt}`);
      return new Promise<void>((resolve) => (finish = resolve));
    },
    interrupt: async () => {},
    reset: async () => {},
    setModel: async () => {},
    setPermissionMode: async (mode) => mode,
    getUsage: async () => {
      state.usageReads++;
      return undefined;
    },
    getMetrics: () => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }),
    listConversations: () => {
      state.lists++;
      return state.list();
    },
    loadConversation: async (id): Promise<LoadedConversation> => {
      loads.push(id);
      await state.load;
      if (state.loadError) throw state.loadError;
      return { history: history(id), resume: () => resumed.push(id) };
    },
    getCommands: async () => [],
    getMcpServers: async () => [],
    toggleMcpServer: async () => {},
    reconnectMcpServer: async () => {},
    onEvent: (next) => {
      listener = next;
      return () => {};
    },
    dispose: () => {},
  };
  const controller = new ChatController({
    files: noFiles,
    optimizer: { optimize: async () => ({ kind: 'skipped', reason: 'short' }) },
    createSession: (_broker, _model, _mode, onSessionId) => {
      if (options.noFolder) throw new Error('Otwórz folder, aby rozmawiać z Claude.');
      report = onSessionId;
      return session;
    },
    initialModel: 'haiku',
    getAutoSend: () => false,
    getOptimizerEnabled: () => true,
    setOptimizerEnabled: async () => {},
    getEditorContext: () => undefined,
    getContextEnabled: () => false,
    setContextEnabled: async () => {},
    lastConversation: {
      enabled: () => options.enabled ?? true,
      get: () => memory.value,
      set: (id) => (memory.value = id),
      timeoutMs: options.timeoutMs ?? 60_000,
    },
  });
  const messages: HostMessage[] = [];
  const post = (message: HostMessage) => messages.push(message);
  controller.attach(post);
  const send = async (message: WebviewMessage) => {
    void controller.handle(message);
    await settle();
  };
  const submit = (text: string) => send({ type: 'submit', text });
  const show = () => send({ type: 'ready' });
  const log = () => messages.filter((m) => m.type === 'user_message' || m.type === 'agent_event' || m.type === 'note');
  const replay = async () => {
    messages.length = 0;
    await show();
    return log();
  };
  const phase = () =>
    messages.filter((m): m is Extract<HostMessage, { type: 'state' }> => m.type === 'state').at(-1)?.state.phase;
  const emit = async (event: AgentEvent) => {
    listener(event);
    await settle();
  };
  const finishTurn = async () => {
    listener({ type: 'turn_end', reason: 'completed' });
    finish();
    await settle();
  };
  const report_ = (id: string) => report(id);
  return { controller, memory, state, sent, loads, resumed, messages, send, submit, show, log, replay, phase, emit, finishTurn, report: report_ };
}

const loaded = (id: string, when: string): HostMessage[] => [
  ...historyMessages(history(id)),
  { type: 'note', text: `Wznowiono ostatnią rozmowę (${when}).` },
];

describe('continuing the last conversation', () => {
  it('loads the remembered one, not the newest, and continues it without a prompt', async () => {
    const t = setup({ remembered: 'mine' });
    await t.show();
    assert.deepEqual(t.log(), loaded('mine', '5 min temu'));
    assert.deepEqual([t.resumed, t.sent], [['mine'], []]);
    assert.equal(t.phase(), 'idle');
    assert.equal(t.state.usageReads, 1);
    await t.submit('dalej');
    assert.deepEqual(t.sent, ['mine: dalej']);
  });

  it('takes the newest only when nothing was ever remembered', async () => {
    const t = setup();
    await t.show();
    assert.deepEqual(t.resumed, ['elsewhere']);
    assert.equal(t.memory.value, 'elsewhere');
  });

  it('starts empty after New Conversation or /clear, and with the setting off', async () => {
    for (const options of [{ remembered: '' }, { remembered: 'mine', enabled: false }]) {
      const t = setup(options);
      await t.show();
      assert.deepEqual([t.log(), t.loads, t.state.lists], [[], [], 0]);
    }
  });

  it('remembers what is started, cleared and resumed', async () => {
    const t = setup({ remembered: '' });
    await t.show();
    await t.submit('hej');
    t.report('first');
    assert.equal(t.memory.value, 'first');
    await t.finishTurn();

    await t.submit('/clear');
    await t.emit({ type: 'conversation_reset' });
    // The id that Claude reports in the turn of `/clear` has nothing in it.
    t.report('cleared');
    assert.equal(t.memory.value, '');
    await t.finishTurn();
    await t.submit('znowu');
    t.report('cleared');
    assert.equal(t.memory.value, 'cleared');
    await t.finishTurn();

    await t.send({ type: 'new_conversation' });
    assert.equal(t.memory.value, '');
    t.report('dropped');
    assert.equal(t.memory.value, '');

    await t.submit('/resume');
    await t.send({ type: 'sessions_pick', id: 'old' });
    assert.equal(t.memory.value, 'old');
  });

  it('stays empty without an error when there is nothing to load', async () => {
    const cases: [string, ReturnType<typeof setup>][] = [
      ['deleted', setup({ remembered: 'gone' })],
      ['no folder', setup({ remembered: 'mine', noFolder: true })],
      ['unreadable', setup({ remembered: 'mine' })],
      ['list fails', setup({ remembered: 'mine' })],
      ['no conversations', setup()],
    ];
    cases[2]![1].state.loadError = new Error('ENOENT');
    cases[3]![1].state.list = async () => {
      throw new Error('EACCES');
    };
    cases[4]![1].state.list = async () => [];
    for (const [name, t] of cases) {
      await t.show();
      assert.deepEqual([t.log(), t.resumed], [[], []], name);
    }
  });

  it('gives up on a slow list and drops the late answer', async () => {
    const t = setup({ remembered: 'mine', timeoutMs: 1 });
    const list = deferred<ConversationInfo[]>();
    t.state.list = () => list.promise;
    await t.show();
    await t.submit('hej');
    // The message waits for the bounded time only.
    while (!t.sent.length) await new Promise((resolve) => setTimeout(resolve, 1));
    assert.deepEqual(t.sent, ['new: hej']);
    list.resolve(items);
    await settle();
    assert.deepEqual([t.loads, t.resumed, t.log().length], [[], [], 1]);
  });

  it('holds a message sent during the load for the resumed conversation', async () => {
    const t = setup({ remembered: 'mine' });
    const load = deferred();
    t.state.load = load.promise;
    await t.show();
    await t.submit('dalej');
    assert.deepEqual([t.sent, t.phase()], [[], 'optimizing']);
    load.resolve();
    await settle();
    assert.deepEqual(t.sent, ['mine: dalej']);
    assert.equal(t.phase(), 'running');
    assert.deepEqual(await t.replay(), [...loaded('mine', '5 min temu'), { type: 'user_message', sent: 'dalej' }]);
  });

  it('does not send a message that was stopped while waiting', async () => {
    const t = setup({ remembered: 'mine' });
    const load = deferred();
    t.state.load = load.promise;
    await t.show();
    await t.submit('dalej');
    await t.send({ type: 'stop' });
    load.resolve();
    await settle();
    assert.deepEqual([t.sent, t.resumed, t.phase()], [[], ['mine'], 'idle']);
  });

  it('is cancelled by /resume, New Conversation, a pick and /clear', async () => {
    const cancels: [string, (t: ReturnType<typeof setup>) => Promise<unknown>][] = [
      ['/resume', (t) => t.submit('/resume')],
      ['New Conversation', (t) => t.send({ type: 'new_conversation' })],
      ['command', (t) => t.controller.newConversation()],
      ['pick', (t) => t.send({ type: 'sessions_pick', id: 'old' })],
      ['/clear', (t) => t.submit('/clear')],
    ];
    for (const [name, cancel] of cancels) {
      const t = setup({ remembered: 'mine' });
      const load = deferred();
      t.state.load = load.promise;
      await t.show();
      await cancel(t);
      load.resolve();
      await settle();
      assert.deepEqual(t.resumed, [], name);
      assert.ok(!t.log().some((m) => m.type === 'note'), name);
    }
  });

  it('loads once, however often the view is created', async () => {
    const t = setup({ remembered: 'mine' });
    await t.show();
    assert.deepEqual(await t.replay(), loaded('mine', '5 min temu'));
    t.controller.attach(() => {});
    await t.show();
    assert.deepEqual([t.loads, t.resumed, t.state.lists], [['mine'], ['mine'], 1]);
  });

  it('keeps the model, the mode and the draft', async () => {
    const t = setup({ remembered: 'mine' });
    await t.send({ type: 'set_permission_mode', mode: 'plan' });
    await t.send({ type: 'ready', draft: 'szkic' });
    const state = t.messages.filter((m) => m.type === 'state').at(-1);
    assert.ok(state?.type === 'state');
    assert.deepEqual([state.state.model, state.state.permissionMode], ['haiku', 'plan']);
    assert.ok(t.messages.some((m) => m.type === 'draft' && m.draft === 'szkic'));
  });

  it('does nothing after dispose', async () => {
    const t = setup({ remembered: 'mine' });
    const load = deferred();
    t.state.load = load.promise;
    await t.show();
    t.controller.dispose();
    load.resolve();
    await settle();
    assert.deepEqual(t.resumed, []);
  });
});
