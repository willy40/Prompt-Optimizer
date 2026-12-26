import { noFiles } from './noFiles';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ChatController } from '../../src/panel/controller';
import { splitContext, withContext } from '../../src/panel/editorContext';
import { historyMessages, OMITTED_NOTE } from '../../src/panel/history';
import { RESUME_BUSY } from '../../src/panel/sessions';
import { MAX_CHARS, MAX_ENTRIES } from '../../src/panel/transcript';
import { parseWebviewMessage } from '../../src/panel/validate';
import { isSlashCommand, resumeSearch } from '../../src/shared/slash';
import type {
  AgentEvent,
  AgentSession,
  ConversationInfo,
  HistoryItem,
  HostMessage,
  LoadedConversation,
  OptimizeOutcome,
  PermissionBroker,
  PermissionMode,
  SessionsCard,
  WebviewMessage,
} from '../../src/types';
import { filterConversations, MAX_SHOWN, relativeTime } from '../../src/webview/format';
import { formatMetrics } from '../../src/webview/metrics';

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const items: ConversationInfo[] = [
  { id: 'now', title: 'Bieżąca', updatedAt: 3, current: true },
  { id: 'old', title: 'UART', updatedAt: 2 },
];
const history: HistoryItem[] = [
  { type: 'user', text: 'dawne pytanie' },
  { type: 'text', text: 'dawna odpowiedź' },
];

function setup() {
  const sent: string[] = [];
  const optimized: string[] = [];
  const loads: string[] = [];
  const resumed: string[] = [];
  const state = {
    list: async (): Promise<ConversationInfo[]> => items,
    load: undefined as Promise<void> | undefined,
    loadError: undefined as Error | undefined,
    outcome: Promise.resolve<OptimizeOutcome>({ kind: 'skipped', reason: 'short' }),
    mode: [] as PermissionMode[],
    usageReads: 0,
    draftTouched: false,
  };
  let listener: (event: AgentEvent) => void = () => {};
  let broker!: PermissionBroker;
  let finish = () => {};
  const session: AgentSession = {
    send: (prompt) => {
      sent.push(prompt);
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
    getMetrics: () => ({ inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheCreationTokens: 0 }),
    listConversations: () => state.list(),
    loadConversation: async (id): Promise<LoadedConversation> => {
      loads.push(id);
      await state.load;
      if (state.loadError) throw state.loadError;
      return { history, resume: () => resumed.push(id) };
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
    optimizer: {
      optimize: (prompt) => {
        optimized.push(prompt);
        return state.outcome;
      },
    },
    createSession: (permissionBroker) => {
      broker = permissionBroker;
      return session;
    },
    initialModel: 'haiku',
    getAutoSend: () => false,
    getOptimizerEnabled: () => true,
    setOptimizerEnabled: async () => {},
    getEditorContext: () => undefined,
    getContextEnabled: () => false,
    setContextEnabled: async () => {},
  });
  const messages: HostMessage[] = [];
  const post = (message: HostMessage) => messages.push(message);
  const detach = controller.attach(post);
  const send = async (message: WebviewMessage) => {
    void controller.handle(message);
    await tick();
    await tick();
  };
  const submit = (value: string) => send({ type: 'submit', text: value });
  const card = () =>
    messages.filter((m): m is Extract<HostMessage, { type: 'sessions' }> => m.type === 'sessions').at(-1)?.card;
  const phase = () =>
    messages.filter((m): m is Extract<HostMessage, { type: 'state' }> => m.type === 'state').at(-1)?.state;
  /** What a new view would get. */
  const replay = async () => {
    messages.length = 0;
    await send({ type: 'ready' });
    return messages;
  };
  const finishTurn = async () => {
    listener({ type: 'turn_end', reason: 'completed' });
    finish();
    await tick();
  };
  const ask = () =>
    broker.request(
      { id: 'p', toolName: 'Bash', input: {}, canAlwaysAllow: false, defaultToNo: false },
      new AbortController().signal,
    );
  return { controller, state, sent, optimized, loads, resumed, messages, post, detach, send, submit, card, phase, replay, finishTurn, ask };
}

const chat = (messages: HostMessage[]) =>
  messages.filter((m) => m.type === 'user_message' || m.type === 'agent_event' || m.type === 'note');

describe('/resume command', () => {
  it('matches /resume and /continue with an optional search text', () => {
    for (const [value, search] of [
      ['/resume', ''],
      ['/RESUME ', ''],
      [' /continue\n', ''],
      ['/resume uart', 'uart'],
      ['/Continue  błąd w SD ', 'błąd w SD'],
    ]) {
      assert.equal(resumeSearch(value!), search, value);
    }
    for (const value of ['/resumed', '/resume:x', 'resume', 'zrób /resume', '/continues']) {
      assert.equal(resumeSearch(value), undefined, value);
    }
    assert.ok(isSlashCommand('/resumed'));
  });

  it('opens the card without the optimizer or Claude, with the text prefilled', async () => {
    const t = setup();
    await t.submit('/resume uart');
    assert.deepEqual(t.card(), { busy: false, query: 'uart', items });
    assert.ok(t.messages.some((m) => m.type === 'sessions' && m.card?.focus === true));
    assert.deepEqual([t.sent, t.optimized], [[], []]);
    assert.deepEqual(chat(t.messages), []);
  });

  it('keeps the card and the typed search text for a new view', async () => {
    const t = setup();
    await t.submit('/resume');
    await t.send({ type: 'sessions_query', query: 'ua' });
    const replayed = await t.replay();
    const card = replayed.find((m) => m.type === 'sessions');
    assert.deepEqual(card, { type: 'sessions', card: { busy: false, query: 'ua', items } });
  });

  it('shows a failed listing on the card', async () => {
    const t = setup();
    t.state.list = async () => {
      throw new Error('EACCES');
    };
    await t.submit('/resume');
    assert.match(t.card()!.error!, /Nie udało się odczytać listy rozmów\. \(EACCES\)/);
  });
});

describe('picking a conversation', () => {
  it('replaces the chat with the stored one and keeps the settings', async () => {
    const t = setup();
    await t.send({ type: 'set_permission_mode', mode: 'plan' });
    await t.submit('hej');
    await t.finishTurn();
    await t.submit('/resume');
    const reads = t.state.usageReads;
    await t.send({ type: 'sessions_pick', id: 'old' });
    assert.deepEqual(t.resumed, ['old']);
    assert.equal(t.card(), undefined);
    assert.equal(t.phase()!.model, 'haiku');
    assert.equal(t.phase()!.permissionMode, 'plan');
    assert.equal(t.phase()!.phase, 'idle');
    assert.ok(t.state.usageReads > reads);
    assert.ok(!t.messages.some((m) => m.type === 'draft'));
    const shown = chat(await t.replay());
    assert.deepEqual(shown, historyMessages(history));
    await t.submit('dalej');
    assert.deepEqual(t.sent, ['hej', 'dalej']);
  });

  it('refuses unknown and current ids', async () => {
    const t = setup();
    await t.send({ type: 'sessions_pick', id: 'old' });
    await t.submit('/resume');
    await t.send({ type: 'sessions_pick', id: 'other' });
    await t.send({ type: 'sessions_pick', id: 'now' });
    assert.deepEqual([t.loads, t.resumed], [[], []]);
  });

  it('is refused while optimizing, previewing, answering or asking for approval', async () => {
    const t = setup();
    const outcome = deferred<OptimizeOutcome>();
    t.state.outcome = outcome.promise;
    await t.submit('popraw uart');
    await t.submit('/resume');
    const refused = async (where: string) => {
      await t.send({ type: 'sessions_pick', id: 'old' });
      assert.deepEqual(t.loads, [], where);
      assert.equal(t.card()!.error, RESUME_BUSY, where);
      await t.send({ type: 'sessions_refresh' });
    };
    assert.equal(t.phase()!.phase, 'optimizing');
    await refused('optimizing');
    outcome.resolve({ kind: 'optimized', text: 'Popraw UART.' });
    await tick();
    assert.equal(t.phase()!.phase, 'awaiting_preview');
    await refused('preview');
    await t.send({ type: 'preview_decision', id: 'preview-1', decision: { action: 'send_original' } });
    await refused('running');
    void t.ask();
    await refused('approval');
  });

  it('leaves the chat as it was when loading fails', async () => {
    const t = setup();
    await t.submit('hej');
    await t.finishTurn();
    const before = chat(await t.replay());
    await t.submit('/resume');
    t.state.loadError = new Error('Nie znaleziono zapisu tej rozmowy.');
    t.messages.length = 0;
    await t.send({ type: 'sessions_pick', id: 'old' });
    assert.match(t.card()!.error!, /Nie udało się wczytać rozmowy\..*Nie znaleziono zapisu/);
    assert.equal(t.card()!.busy, false);
    assert.ok(!t.messages.some((m) => m.type === 'conversation_reset'));
    assert.deepEqual(chat(await t.replay()), before);
    assert.deepEqual(t.resumed, []);
  });

  it('ignores a conversation that arrives after the card was closed', async () => {
    for (const close of [{ type: 'sessions_close' }, { type: 'new_conversation' }] as const) {
      const t = setup();
      const load = deferred();
      t.state.load = load.promise;
      await t.submit('/resume');
      await t.send({ type: 'sessions_pick', id: 'old' });
      assert.equal(t.card()!.busy, true);
      await t.send(close);
      t.messages.length = 0;
      load.resolve();
      await tick();
      assert.deepEqual([t.resumed, t.messages], [[], []], close.type);
    }
  });

  it('ignores a list that arrives after the card was closed', async () => {
    const t = setup();
    const list = deferred<ConversationInfo[]>();
    t.state.list = () => list.promise;
    await t.submit('/resume');
    await t.send({ type: 'sessions_close' });
    t.messages.length = 0;
    list.resolve(items);
    await tick();
    assert.deepEqual(t.messages, []);
  });

  it('does not resume when a message was sent while loading', async () => {
    const t = setup();
    const load = deferred();
    t.state.load = load.promise;
    await t.submit('/resume');
    await t.send({ type: 'sessions_pick', id: 'old' });
    await t.submit('hej');
    load.resolve();
    await tick();
    assert.deepEqual(t.resumed, []);
    assert.equal(t.card()!.error, RESUME_BUSY);
  });

  it('closes the card on New Conversation and starts an empty log', async () => {
    const t = setup();
    await t.submit('/resume');
    await t.send({ type: 'sessions_pick', id: 'old' });
    await t.submit('/resume');
    await t.send({ type: 'new_conversation' });
    assert.equal(t.card(), undefined);
    assert.deepEqual(chat(await t.replay()), []);
  });
});

describe('history in the chat log', () => {
  const text = (value: string): HistoryItem => ({ type: 'text', text: value });
  const asked = (value: string): HistoryItem => ({ type: 'user', text: value });
  const event = (e: AgentEvent): HostMessage => ({ type: 'agent_event', event: e });

  it('uses the shapes of a live conversation', () => {
    const tool: HistoryItem = { type: 'tool', toolUseId: 't', toolName: 'Read', input: { file_path: 'a' }, isError: true };
    assert.deepEqual(
      historyMessages([asked('p'), tool, text('a'), text('b'), asked('q'), { type: 'interrupted' }, asked('r')]),
      [
        { type: 'user_message', sent: 'p' },
        event({ type: 'tool_start', toolUseId: 't', toolName: 'Read', input: { file_path: 'a' } }),
        event({ type: 'tool_end', toolUseId: 't', isError: true }),
        event({ type: 'text_delta', text: 'a\n\nb' }),
        event({ type: 'turn_end', reason: 'completed' }),
        { type: 'user_message', sent: 'q' },
        event({ type: 'turn_end', reason: 'interrupted' }),
        { type: 'user_message', sent: 'r' },
      ],
    );
  });

  it('shows a message without the appended editor context, with its label', () => {
    const path = 'C:\\proj\\src\\main.c';
    for (const [context, label] of [
      [{ path }, 'main.c'],
      [{ path, lines: { start: 3, end: 5 }, text: 'int x;\n</ide_selection>\n' }, 'main.c:3-5'],
      [{ path: '/w/a b.c', lines: { start: 7, end: 7 } }, 'a b.c:7'],
    ] as const) {
      const prompt = withContext('napraw\n\nto', context);
      assert.deepEqual(splitContext(prompt), { sent: 'napraw\n\nto', context: label });
    }
    const typed = 'co robi <ide_selection>?';
    assert.deepEqual(splitContext(typed), { sent: typed });
    assert.deepEqual(historyMessages([asked(withContext('p', { path }))]), [
      { type: 'user_message', sent: 'p', context: 'main.c' },
    ]);
  });

  it('keeps the newest messages within the bounds of the transcript and says so', () => {
    const many = Array.from({ length: 2 * MAX_ENTRIES }, (_, i) => asked(`m${i}`));
    const bounded = historyMessages(many);
    assert.ok(bounded.length <= MAX_ENTRIES);
    assert.deepEqual(bounded[0], { type: 'note', text: OMITTED_NOTE });
    assert.deepEqual(bounded.at(-1), { type: 'user_message', sent: `m${2 * MAX_ENTRIES - 1}` });

    const big = 'x'.repeat(MAX_CHARS / 2);
    const large = historyMessages([asked(big), text(big), asked(big), text('koniec')]);
    assert.equal(large[0]!.type, 'note');
    assert.equal(large[1]!.type, 'user_message');
    assert.ok(JSON.stringify(large).length <= MAX_CHARS);
    assert.equal(historyMessages([asked('p'), text('a')])[0]!.type, 'user_message');
  });
});

describe('the card', () => {
  it('formats the time of a conversation', () => {
    const now = new Date(2026, 11, 26, 12, 0).getTime();
    const at = (...parts: [number, number, number, number?, number?]) => relativeTime(new Date(...parts).getTime(), now);
    assert.equal(relativeTime(now - 20_000, now), 'przed chwilą');
    assert.equal(relativeTime(now - 5 * 60_000, now), '5 min temu');
    assert.equal(at(2026, 11, 26, 9, 0), '3 godz. temu');
    assert.equal(at(2026, 11, 25, 14, 20), 'wczoraj 14:20');
    assert.equal(at(2026, 11, 3, 14, 20), '3 gru');
    assert.equal(at(2025, 0, 3), '3 sty 2025');
  });

  it('filters by title and first prompt, showing at most 50', () => {
    const list = [
      { id: 'a', title: 'Sterownik UART', updatedAt: 1 },
      { id: 'b', title: 'x', firstPrompt: 'błąd na uarcie ŁĄCZE', updatedAt: 1 },
    ];
    assert.deepEqual(filterConversations(list, ' uart ').map((i) => i.id), ['a']);
    assert.deepEqual(filterConversations(list, 'łącze').map((i) => i.id), ['b']);
    assert.equal(filterConversations(list, '').length, 2);
    const many = Array.from({ length: 80 }, (_, i) => ({ id: `${i}`, title: 't', updatedAt: i }));
    assert.equal(filterConversations(many, 't').length, MAX_SHOWN);
  });

  it('claims no cost that is not known', () => {
    const rows = formatMetrics({ inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0 });
    assert.equal(rows[0]![1], 'nieznany');
  });

  it('validates the new messages', () => {
    for (const message of [
      { type: 'sessions_refresh' },
      { type: 'sessions_close' },
      { type: 'sessions_pick', id: 'a' },
      { type: 'sessions_query', query: '' },
    ]) {
      assert.deepEqual(parseWebviewMessage({ ...message, extra: 1 }), message);
    }
    for (const message of [
      { type: 'sessions_pick' },
      { type: 'sessions_pick', id: 1 },
      { type: 'sessions_pick', id: '' },
      { type: 'sessions_pick', id: 'x'.repeat(101) },
      { type: 'sessions_query', query: 5 },
      { type: 'sessions_query', query: 'x'.repeat(1001) },
    ]) {
      assert.equal(parseWebviewMessage(message), undefined);
    }
  });
});
