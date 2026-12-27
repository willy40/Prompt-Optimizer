import { noFiles } from './noFiles';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ChatController } from '../../src/panel/controller';
import type {
  AgentEvent,
  AgentSession,
  ClaudeModel,
  EditorContext,
  HostMessage,
  OptimizeOutcome,
  PermissionBroker,
  PermissionDecision,
  PermissionReply,
  PermissionMode,
  PermissionRequest,
  PreviewDecision,
  UsageInfo,
  WebviewMessage,
} from '../../src/types';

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

class FakeSession implements AgentSession {
  sent: string[] = [];
  turns: ReturnType<typeof deferred<void>>[] = [];
  models: ClaudeModel[] = [];
  interrupts = 0;
  modes: PermissionMode[] = [];
  answerMode: (mode: PermissionMode) => Promise<PermissionMode> = async (mode) => mode;
  resets = 0;
  disposed = false;
  resetGate: Promise<void> = Promise.resolve();
  usage: () => Promise<UsageInfo | undefined> = async () => undefined;
  private listeners = new Set<(event: AgentEvent) => void>();

  send(prompt: string): Promise<void> {
    this.sent.push(prompt);
    const turn = deferred();
    this.turns.push(turn);
    return turn.promise;
  }
  async interrupt() {
    this.interrupts++;
  }
  reset() {
    this.resets++;
    return this.resetGate;
  }
  async setModel(model: ClaudeModel) {
    this.models.push(model);
  }
  setPermissionMode(mode: PermissionMode) {
    this.modes.push(mode);
    return this.answerMode(mode);
  }
  getUsage() {
    return this.usage();
  }
  async listConversations() {
    return [];
  }
  async loadConversation(): Promise<never> {
    throw new Error('not used');
  }
  async getCommands() {
    return [];
  }
  async getMcpServers() {
    return [];
  }
  async toggleMcpServer() {}
  async reconnectMcpServer() {}
  metrics = { costUsd: 1.5, inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheCreationTokens: 4 };
  getMetrics() {
    return { ...this.metrics };
  }
  onEvent(listener: (event: AgentEvent) => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
  dispose() {
    this.disposed = true;
  }
  emit(event: AgentEvent) {
    for (const listener of this.listeners) listener(event);
  }
  end(reason: 'completed' | 'interrupted' = 'completed') {
    this.emit({ type: 'turn_end', reason });
    this.turns.at(-1)?.resolve();
  }
}

function setup(options: { autoSend?: boolean; createError?: string; initialMode?: PermissionMode } = {}) {
  const session = new FakeSession();
  const calls: { prompt: string; signal: AbortSignal; result: ReturnType<typeof deferred<OptimizeOutcome>> }[] = [];
  let broker!: PermissionBroker;
  let enabled = true;
  const created: ClaudeModel[] = [];
  const createdModes: PermissionMode[] = [];
  const remembered = { models: [] as ClaudeModel[], modes: [] as PermissionMode[] };
  const config = { createError: options.createError };
  const editor: { context?: EditorContext; enabled: boolean } = { enabled: true };
  const controller = new ChatController({
    files: noFiles,
    optimizer: {
      optimize(prompt, signal) {
        const result = deferred<OptimizeOutcome>();
        calls.push({ prompt, signal, result });
        return result.promise;
      },
    },
    createSession(permissionBroker, model, mode) {
      if (config.createError) throw new Error(config.createError);
      broker = permissionBroker;
      created.push(model);
      createdModes.push(mode);
      return session;
    },
    initialModel: 'sonnet',
    initialMode: options.initialMode,
    rememberModel: (model) => void remembered.models.push(model),
    rememberMode: (mode) => void remembered.modes.push(mode),
    getAutoSend: () => options.autoSend ?? false,
    getOptimizerEnabled: () => enabled,
    setOptimizerEnabled: async (value) => {
      enabled = value;
    },
    getEditorContext: () => editor.context,
    getContextEnabled: () => editor.enabled,
    setContextEnabled: async (value) => {
      editor.enabled = value;
    },
  });
  const messages: HostMessage[] = [];
  const detach = controller.attach((message) => messages.push(message));

  const send = (message: WebviewMessage) => controller.handle(message);
  const of = <T extends HostMessage['type']>(type: T) =>
    messages.filter((m): m is Extract<HostMessage, { type: T }> => m.type === type);
  const phase = () => of('state').at(-1)?.state.phase;
  const mode = () => of('state').at(-1)?.state.permissionMode;
  const events = () => of('agent_event').map((m) => m.event);

  async function optimizeWith(text: string, outcome: OptimizeOutcome) {
    void send({ type: 'submit', text });
    calls.at(-1)!.result.resolve(outcome);
    await tick();
  }
  const running = () => optimizeWith('hi', { kind: 'skipped', reason: 'short' });
  const decide = async (decision: PreviewDecision, id = of('preview').at(-1)?.id ?? of('optimize_failed').at(-1)!.id) => {
    void send({ type: 'preview_decision', id, decision });
    await tick();
  };
  const ask = (patch: Partial<PermissionRequest> = {}, signal = new AbortController().signal) => {
    const result: { value?: PermissionReply } = {};
    void broker
      .request(
        { id: 'p1', toolName: 'Bash', input: { command: 'ls' }, canAlwaysAllow: true, defaultToNo: false, ...patch },
        signal,
      )
      .then((value) => (result.value = value));
    return result;
  };

  return {
    controller, session, calls, messages, created, createdModes, remembered, mode, config, editor, detach,
    send, of, phase, events, optimizeWith, running, decide, ask,
  };
}

const optimized: OptimizeOutcome = { kind: 'optimized', text: 'better' };
const failed: OptimizeOutcome = { kind: 'failed', error: 'timeout' };

describe('prompt flow', () => {
  it('sends skipped prompts unchanged and returns to idle on turn end', async () => {
    const t = setup();
    await t.optimizeWith('/context', { kind: 'skipped', reason: 'slash' });
    assert.deepEqual(t.session.sent, ['/context']);
    assert.deepEqual(t.of('user_message'), [{ type: 'user_message', sent: '/context' }]);
    assert.equal(t.of('preview').length, 0);
    assert.equal(t.phase(), 'running');
    t.session.end();
    assert.equal(t.phase(), 'idle');
  });

  it('goes idle when send resolves without a turn_end', async () => {
    const t = setup();
    await t.running();
    t.session.turns[0]!.resolve();
    await tick();
    assert.equal(t.phase(), 'idle');
  });

  it('previews the rewrite and sends the edited text', async () => {
    const t = setup();
    await t.optimizeWith('original', optimized);
    assert.equal(t.phase(), 'awaiting_preview');
    assert.equal(t.of('preview')[0]!.optimized, 'better');
    assert.equal(t.session.sent.length, 0);
    await t.decide({ action: 'send', text: 'edited' });
    assert.deepEqual(t.session.sent, ['edited']);
    assert.deepEqual(t.of('user_message'), [{ type: 'user_message', sent: 'edited', original: 'original' }]);
  });

  it('sends the original on request', async () => {
    const t = setup();
    await t.optimizeWith('original', optimized);
    await t.decide({ action: 'send_original' });
    assert.deepEqual(t.session.sent, ['original']);
    assert.deepEqual(t.of('user_message'), [{ type: 'user_message', sent: 'original' }]);
  });

  it('cancels without sending', async () => {
    const t = setup();
    await t.optimizeWith('original', optimized);
    await t.decide({ action: 'cancel' });
    assert.equal(t.phase(), 'idle');
    assert.equal(t.session.sent.length, 0);
  });

  it('keeps the preview when the edited text is blank', async () => {
    const t = setup();
    await t.optimizeWith('original', optimized);
    await t.decide({ action: 'send', text: '  \n' });
    assert.equal(t.session.sent.length, 0);
    assert.equal(t.phase(), 'awaiting_preview');
  });

  it('sends at once with autoSend and shows what was sent', async () => {
    const t = setup({ autoSend: true });
    await t.optimizeWith('original', optimized);
    assert.deepEqual(t.session.sent, ['better']);
    assert.equal(t.of('user_message')[0]!.original, 'original');
    assert.equal(t.of('preview').length, 0);
  });

  it('never sends automatically after a failure, even with autoSend', async () => {
    const t = setup({ autoSend: true });
    await t.optimizeWith('original', failed);
    assert.equal(t.session.sent.length, 0);
    assert.equal(t.of('optimize_failed')[0]!.error, 'timeout');
    await t.decide({ action: 'send', text: 'x' });
    assert.equal(t.session.sent.length, 0);
    await t.decide({ action: 'send_original' });
    assert.deepEqual(t.session.sent, ['original']);
  });

  it('ignores stale ids and double clicks', async () => {
    const t = setup();
    await t.optimizeWith('original', optimized);
    await t.decide({ action: 'send_original' }, 'nope');
    assert.equal(t.session.sent.length, 0);
    const id = t.of('preview')[0]!.id;
    await t.decide({ action: 'send', text: 'a' }, id);
    await t.decide({ action: 'send', text: 'a' }, id);
    assert.deepEqual(t.session.sent, ['a']);
  });

  it('ignores blank submits and submits while busy', async () => {
    const t = setup();
    await t.send({ type: 'submit', text: '   ' });
    assert.equal(t.calls.length, 0);
    void t.send({ type: 'submit', text: 'one' });
    await t.send({ type: 'submit', text: 'two' });
    assert.equal(t.calls.length, 1);
  });

  it('ignores malformed messages', async () => {
    const t = setup();
    for (const bad of [null, 5, { type: 'submit' }, { type: 'set_model', model: 'gpt' }, { type: 'x' }]) {
      await t.send(bad as unknown as WebviewMessage);
    }
    assert.equal(t.messages.length, 0);
  });

  it('reports a session creation error and can retry', async () => {
    const t = setup({ createError: 'Otwórz folder' });
    await t.running();
    assert.deepEqual(t.events(), [{ type: 'error', message: 'Otwórz folder' }]);
    assert.equal(t.phase(), 'idle');
    t.config.createError = undefined;
    await t.running();
    assert.deepEqual(t.session.sent, ['hi']);
  });

  it('reports a rejected send once', async () => {
    const t = setup();
    await t.running();
    t.session.emit({ type: 'error', message: 'boom' });
    t.session.turns[0]!.reject(new Error('boom'));
    await tick();
    assert.equal(t.events().length, 1);
    assert.equal(t.phase(), 'idle');

    await t.running();
    t.session.turns[1]!.reject(new Error('lost'));
    await tick();
    assert.deepEqual(t.events().at(-1), { type: 'error', message: 'lost' });
    assert.equal(t.phase(), 'idle');
  });
});

describe('stop and new conversation', () => {
  it('aborts optimizing and ignores the late result without an error card', async () => {
    const t = setup({ autoSend: true });
    void t.send({ type: 'submit', text: 'original' });
    await t.send({ type: 'stop' });
    assert.equal(t.calls[0]!.signal.aborted, true);
    assert.equal(t.phase(), 'idle');
    t.calls[0]!.result.resolve(failed);
    await tick();
    assert.equal(t.of('optimize_failed').length, 0);
    assert.equal(t.phase(), 'idle');
  });

  it('does not let a stopped result reach the next submit', async () => {
    const t = setup({ autoSend: true });
    void t.send({ type: 'submit', text: 'first' });
    await t.send({ type: 'stop' });
    void t.send({ type: 'submit', text: 'second' });
    t.calls[0]!.result.resolve(optimized);
    await tick();
    assert.equal(t.session.sent.length, 0);
    assert.equal(t.phase(), 'optimizing');
  });

  it('interrupts a running turn and stays running until it ends', async () => {
    const t = setup();
    await t.running();
    const permission = t.ask();
    await t.send({ type: 'stop' });
    await t.send({ type: 'stop' });
    await tick();
    assert.equal(permission.value, 'deny');
    assert.equal(t.session.interrupts, 1);
    assert.equal(t.phase(), 'running');
    const late = t.ask({ id: 'p2' });
    await tick();
    assert.equal(late.value, 'deny');
    t.session.end('interrupted');
    assert.equal(t.phase(), 'idle');
  });

  it('clears the panel, resets the session and drops late events', async () => {
    const t = setup();
    await t.running();
    const permission = t.ask();
    const gate = deferred();
    t.session.resetGate = gate.promise;
    const done = t.send({ type: 'new_conversation' });
    await tick();
    assert.equal(permission.value, 'deny');
    assert.equal(t.session.interrupts, 1);
    assert.equal(t.session.resets, 1);
    assert.equal(t.phase(), 'idle');
    const before = t.messages.length;
    t.session.emit({ type: 'text_delta', text: 'late' });
    t.session.turns[0]!.reject(new Error('aborted'));
    await tick();
    assert.equal(t.messages.length, before);

    await t.running();
    assert.equal(t.session.sent.length, 1, 'send waits for reset');
    gate.resolve();
    await done;
    await tick();
    assert.equal(t.session.sent.length, 2);
    assert.equal(t.phase(), 'running');
  });

  it('drops a preview on New Conversation', async () => {
    const t = setup();
    await t.optimizeWith('original', optimized);
    const id = t.of('preview')[0]!.id;
    await t.controller.newConversation();
    await t.decide({ action: 'send_original' }, id);
    assert.equal(t.session.sent.length, 0);
  });

  it('clears on /clear without resetting or breaking the turn', async () => {
    const t = setup();
    await t.running();
    t.session.emit({ type: 'conversation_reset' });
    assert.equal(t.of('conversation_reset').length, 1);
    assert.equal(t.session.resets, 0);
    assert.equal(t.phase(), 'running');
    t.session.emit({ type: 'text_delta', text: 'cleared' });
    t.session.end();
    assert.equal(t.phase(), 'idle');
  });

  it('dispose denies requests and disposes the session', async () => {
    const t = setup();
    await t.running();
    const permission = t.ask();
    t.controller.dispose();
    await tick();
    assert.equal(permission.value, 'deny');
    assert.equal(t.session.disposed, true);
  });
});

describe('settings', () => {
  it('creates the session with the selected model and forwards changes', async () => {
    const t = setup();
    await t.send({ type: 'set_model', model: 'opus' });
    await t.running();
    assert.deepEqual(t.created, ['opus']);
    await t.send({ type: 'set_model', model: 'haiku' });
    assert.deepEqual(t.session.models, ['haiku']);
  });

  it('maps model_changed ids and ignores unknown ones', async () => {
    const t = setup();
    await t.running();
    t.session.emit({ type: 'model_changed', model: 'claude-opus-5-5' });
    assert.equal(t.of('state').at(-1)!.state.model, 'opus');
    t.session.emit({ type: 'model_changed', model: 'something-else' });
    assert.equal(t.of('state').at(-1)!.state.model, 'opus');
    assert.deepEqual(t.session.models, []);
  });

  it('toggles the optimizer', async () => {
    const t = setup();
    await t.send({ type: 'set_optimizer_enabled', enabled: false });
    assert.equal(t.of('state').at(-1)!.state.optimizerEnabled, false);
    t.controller.refreshState();
    assert.equal(t.of('state').length, 2);
  });
});

describe('permission mode', () => {
  const pick = (mode: PermissionMode): WebviewMessage => ({ type: 'set_permission_mode', mode });

  it('starts as Manual and passes a mode picked before the session to it', async () => {
    const t = setup({ createError: 'no folder' });
    await t.send({ type: 'ready' });
    assert.equal(t.mode(), 'default');
    await t.send(pick('plan'));
    t.config.createError = undefined;
    await t.running();
    assert.deepEqual(t.createdModes, ['plan']);
    assert.equal(t.mode(), 'plan');
  });

  it('changes the mode while running and shows the resolved one', async () => {
    const t = setup();
    await t.running();
    t.session.answerMode = async () => 'default';
    await t.send(pick('auto'));
    assert.deepEqual(t.session.modes, ['auto']);
    assert.equal(t.mode(), 'default');
  });

  it('keeps the old mode and reports a refusal in Polish', async () => {
    const t = setup();
    await t.running();
    await t.send(pick('plan'));
    t.session.answerMode = async () => {
      throw new Error('auto not available');
    };
    await t.send(pick('auto'));
    assert.equal(t.mode(), 'plan');
    const [event] = t.events();
    assert.equal(event?.type, 'error');
    assert.match(
      event?.type === 'error' ? event.message : '',
      /trybu „Auto”.*tryb „Plan”.*auto not available/,
    );
  });

  it('follows Claude, but starts a new conversation with the mode the user picked', async () => {
    const t = setup();
    await t.send({ type: 'ready' });
    // Before the first message too.
    await t.send(pick('plan'));
    await t.running();
    t.session.emit({ type: 'permission_mode_changed', mode: 'acceptEdits' });
    assert.equal(t.mode(), 'acceptEdits');
    t.session.end();
    await t.controller.newConversation();
    assert.equal(t.mode(), 'plan');
  });

  it('ignores a change from the conversation being dropped', async () => {
    const t = setup();
    await t.running();
    const gate = deferred();
    t.session.resetGate = gate.promise;
    const done = t.controller.newConversation();
    t.session.emit({ type: 'permission_mode_changed', mode: 'acceptEdits' });
    gate.resolve();
    await done;
    assert.equal(t.mode(), 'default');
  });

  it('rejects modes that are not offered', async () => {
    const t = setup();
    await t.running();
    for (const mode of ['bypassPermissions', 'dontAsk', 'manual', 'toString', 1]) {
      await t.send({ type: 'set_permission_mode', mode } as unknown as WebviewMessage);
    }
    assert.deepEqual(t.session.modes, []);
    assert.equal(t.mode(), 'default');
  });
});

describe('remembered picks', () => {
  const pick = (mode: PermissionMode): WebviewMessage => ({ type: 'set_permission_mode', mode });

  it('starts in the initial mode and keeps it for a new conversation', async () => {
    const t = setup({ initialMode: 'plan' });
    await t.send({ type: 'ready' });
    assert.equal(t.mode(), 'plan');
    await t.running();
    assert.deepEqual(t.createdModes, ['plan']);
    t.session.emit({ type: 'permission_mode_changed', mode: 'acceptEdits' });
    t.session.end();
    await t.controller.newConversation();
    assert.equal(t.mode(), 'plan');
    assert.deepEqual(t.remembered.modes, []);
  });

  it('remembers picks of model and mode, before and with a session', async () => {
    const t = setup();
    await t.send({ type: 'set_model', model: 'opus' });
    await t.send(pick('plan'));
    await t.running();
    await t.send({ type: 'set_model', model: 'haiku' });
    await t.send(pick('auto'));
    assert.deepEqual(t.remembered, { models: ['opus', 'haiku'], modes: ['plan', 'auto'] });
  });

  it('does not remember a refused model or mode', async () => {
    const t = setup();
    await t.running();
    const refuse = async (): Promise<never> => {
      throw new Error('not available');
    };
    t.session.setModel = refuse;
    t.session.answerMode = refuse;
    await t.send({ type: 'set_model', model: 'opus' });
    await t.send(pick('auto'));
    assert.deepEqual(t.remembered, { models: [], modes: [] });
  });

  it('does not let a slower, older pick overwrite a newer one', async () => {
    const t = setup();
    await t.running();
    const slow = deferred();
    t.session.setModel = (model) => (model === 'opus' ? slow.promise : Promise.resolve());
    const older = t.send({ type: 'set_model', model: 'opus' });
    await t.send({ type: 'set_model', model: 'haiku' });
    slow.resolve();
    await older;
    assert.deepEqual(t.remembered.models, ['haiku']);
  });

  it('remembers model_changed only in a /model turn', async () => {
    const t = setup();
    await t.running();
    t.session.emit({ type: 'model_changed', model: 'claude-haiku-4-5' });
    t.session.end();
    assert.deepEqual(t.remembered.models, []);
    await t.optimizeWith('/model opus', { kind: 'skipped', reason: 'slash' });
    t.session.emit({ type: 'model_changed', model: 'claude-opus-5-5' });
    t.session.end();
    assert.deepEqual(t.remembered.models, ['opus']);
    // Between turns it is Claude's own switch.
    t.session.emit({ type: 'model_changed', model: 'claude-sonnet-5' });
    assert.deepEqual(t.remembered.models, ['opus']);
  });
});

describe('permissions', () => {
  it('posts the request, resolves on the decision and closes the card once', async () => {
    const t = setup();
    await t.running();
    const permission = t.ask();
    assert.equal(t.of('permission_request')[0]!.request.id, 'p1');
    await t.send({ type: 'permission_decision', id: 'unknown', decision: 'allow' });
    await t.send({ type: 'permission_decision', id: 'p1', decision: 'allow_always' });
    await t.send({ type: 'permission_decision', id: 'p1', decision: 'deny' });
    await tick();
    assert.equal(permission.value, 'allow_always');
    assert.equal(t.of('permission_closed').length, 1);
  });

  it('downgrades allow_always when it is not offered', async () => {
    const t = setup();
    await t.running();
    const permission = t.ask({ canAlwaysAllow: false });
    await t.send({ type: 'permission_decision', id: 'p1', decision: 'allow_always' });
    await tick();
    assert.equal(permission.value, 'allow');
  });

  it('denies on abort, before and after posting', async () => {
    const t = setup();
    await t.running();
    const abort = new AbortController();
    const first = t.ask({}, abort.signal);
    abort.abort();
    const second = t.ask({ id: 'p2' }, abort.signal);
    await tick();
    assert.equal(first.value, 'deny');
    assert.equal(second.value, 'deny');
    assert.equal(t.of('permission_request').length, 1);
    assert.equal(t.of('permission_closed').length, 1);
  });

  it('denies when the view closes and while there is no view', async () => {
    const t = setup();
    await t.running();
    const first = t.ask();
    t.detach();
    const second = t.ask({ id: 'p2' });
    await tick();
    assert.equal(first.value, 'deny');
    assert.equal(second.value, 'deny');
  });

  it('denies what is left when the turn ends', async () => {
    const t = setup();
    await t.running();
    const permission = t.ask();
    t.session.end();
    await tick();
    assert.equal(permission.value, 'deny');
  });
});

describe('restore', () => {
  it('replays the transcript, including output produced without a view', async () => {
    const t = setup();
    await t.running();
    t.session.emit({ type: 'text_delta', text: 'a' });
    t.detach();
    t.session.emit({ type: 'text_delta', text: 'b' });
    t.session.emit({ type: 'tool_start', toolUseId: 't', toolName: 'Read', input: {} });
    t.session.emit({ type: 'tool_end', toolUseId: 't', isError: false });
    const restored: HostMessage[] = [];
    t.controller.attach((m) => restored.push(m));
    await t.send({ type: 'ready' });
    assert.deepEqual(
      restored.map((m) => (m.type === 'agent_event' ? m.event.type : m.type)),
      ['conversation_reset', 'state', 'user_message', 'text_delta', 'tool_start', 'tool_end'],
    );
    const text = restored[3];
    assert.ok(text?.type === 'agent_event' && text.event.type === 'text_delta');
    assert.equal(text.event.text, 'ab');
  });

  it('restores an open preview and a pending permission', async () => {
    const t = setup();
    await t.optimizeWith('original', optimized);
    await t.send({ type: 'ready' });
    assert.equal(t.of('preview').length, 2);
    assert.equal(t.of('preview')[0]!.id, t.of('preview')[1]!.id);
    await t.decide({ action: 'send_original' });
    t.ask();
    await t.send({ type: 'ready' });
    assert.equal(t.of('permission_request').length, 2);
  });

  it('a stale detach does not remove the newer view', async () => {
    const t = setup();
    const next: HostMessage[] = [];
    t.controller.attach((m) => next.push(m));
    t.detach();
    t.controller.refreshState();
    assert.equal(next.length, 1);
  });
});

describe('session usage', () => {
  const used = (percent: number): UsageInfo => ({ session: { percent } });
  const shown = (t: ReturnType<typeof setup>) => t.of('usage').map((m) => m.usage.session.percent);

  it('is shown when the panel opens, after a turn and on click', async () => {
    const t = setup();
    let percent = 10;
    t.session.usage = async () => used(percent++);
    await t.send({ type: 'ready' });
    await tick();
    assert.deepEqual(shown(t), [10]);

    await t.optimizeWith('hello world', { kind: 'skipped', reason: 'disabled' });
    t.session.end();
    await tick();
    assert.deepEqual(shown(t), [10, 11]);

    await t.send({ type: 'refresh_usage' });
    assert.deepEqual(shown(t), [10, 11, 12]);
  });

  it('keeps the last value on failure and ignores late answers', async () => {
    const t = setup();
    t.session.usage = async () => used(20);
    await t.send({ type: 'refresh_usage' });
    t.session.usage = async () => undefined;
    await t.send({ type: 'refresh_usage' });

    const slow = deferred<UsageInfo | undefined>();
    t.session.usage = () => slow.promise;
    const late = t.send({ type: 'refresh_usage' });
    t.session.usage = async () => used(30);
    await t.send({ type: 'refresh_usage' });
    slow.resolve(used(25));
    await late;
    assert.deepEqual(shown(t), [20, 30]);
  });

  it('stays silent when no session can be created', async () => {
    const t = setup({ createError: 'no folder' });
    await t.send({ type: 'ready' });
    await tick();
    assert.deepEqual([shown(t), t.events()], [[], []]);
  });
});

describe('editor context', () => {
  const selection: EditorContext = { path: '/w/main.c', lines: { start: 3, end: 4 }, text: 'int a;' };

  it('goes to Claude but not to the optimizer, as it was on submit', async () => {
    const t = setup();
    t.editor.context = selection;
    await t.optimizeWith('popraw to', { kind: 'optimized', text: 'Popraw kod.' });
    t.editor.context = { path: '/w/other.c' };
    void t.send({ type: 'preview_decision', id: t.of('preview')[0]!.id, decision: { action: 'send', text: 'Popraw kod.' } });
    await tick();
    assert.equal(t.calls[0]!.prompt, 'popraw to');
    assert.match(t.session.sent[0]!, /^Popraw kod\.\n\n<ide_selection>.*lines 3 to 4 of \/w\/main\.c:\nint a;\n/);
    assert.deepEqual(t.of('user_message'), [
      { type: 'user_message', sent: 'Popraw kod.', original: 'popraw to', context: 'main.c:3-4' },
    ]);
  });

  it('is left out of slash commands and when switched off', async () => {
    const t = setup();
    t.editor.context = selection;
    await t.optimizeWith('/context', { kind: 'skipped', reason: 'slash' });
    t.session.end();
    await tick();
    await t.send({ type: 'set_context_enabled', enabled: false });
    assert.equal(t.of('state').at(-1)!.state.contextEnabled, false);
    await t.optimizeWith('hello', { kind: 'skipped', reason: 'short' });
    assert.deepEqual(t.session.sent, ['/context', 'hello']);
  });

  it('updates the label only when it changes', async () => {
    const t = setup();
    t.editor.context = selection;
    t.controller.editorChanged();
    t.controller.editorChanged();
    t.editor.context = undefined;
    t.controller.editorChanged();
    assert.deepEqual(t.of('editor_context').map((m) => m.label), ['main.c:3-4', undefined]);
    t.editor.context = { path: '/w/a.c' };
    await t.send({ type: 'ready' });
    assert.equal(t.of('editor_context').at(-1)!.label, 'a.c');
  });
});

describe('session metrics', () => {
  const zeros = { costUsd: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 };
  const cards = (t: ReturnType<typeof setup>) => t.of('session_metrics');

  it('answers /cost and /usage locally, without creating a session', async () => {
    const t = setup({ createError: 'no folder' });
    await t.send({ type: 'submit', text: ' /COST ' });
    await t.send({ type: 'submit', text: '/usage' });
    assert.deepEqual(cards(t), [
      { type: 'session_metrics', command: '/COST', metrics: zeros },
      { type: 'session_metrics', command: '/usage', metrics: zeros },
    ]);
    assert.equal(t.calls.length, 0);
    assert.equal(t.created.length, 0);
    assert.deepEqual([t.of('state'), t.events(), t.of('user_message')], [[], [], []]);
  });

  it('passes /cost with arguments to Claude', async () => {
    const t = setup();
    await t.optimizeWith('/cost x', { kind: 'skipped', reason: 'slash' });
    assert.deepEqual(t.session.sent, ['/cost x']);
    assert.equal(cards(t).length, 0);
  });

  it('works while Claude is answering and leaves the turn alone', async () => {
    const t = setup();
    await t.running();
    t.session.emit({ type: 'text_delta', text: '```\na' });
    const card = t.ask();
    await t.send({ type: 'submit', text: '/cost' });
    t.session.emit({ type: 'text_delta', text: 'b\n```' });
    await tick();
    assert.deepEqual(cards(t).map((m) => m.metrics), [t.session.metrics]);
    assert.equal(t.phase(), 'running');
    assert.equal(card.value, undefined);
    assert.equal(t.of('permission_closed').length, 0);
    assert.deepEqual(t.session.sent, ['hi']);
    assert.equal(t.calls.length, 1);

    // A new view gets one unbroken answer and then the card.
    t.messages.length = 0;
    await t.send({ type: 'ready' });
    assert.deepEqual(
      t.messages.filter((m) => ['user_message', 'agent_event', 'session_metrics'].includes(m.type)),
      [
        { type: 'user_message', sent: 'hi' },
        { type: 'agent_event', event: { type: 'text_delta', text: '```\nab\n```' } },
        { type: 'session_metrics', command: '/cost', metrics: t.session.metrics },
      ],
    );
  });

  it('does not merge an answer into an earlier turn', async () => {
    const t = setup();
    await t.running();
    t.session.emit({ type: 'text_delta', text: 'one' });
    t.session.end();
    await tick();
    await t.send({ type: 'submit', text: '/cost' });
    await t.running();
    t.session.emit({ type: 'text_delta', text: 'two' });
    t.messages.length = 0;
    await t.send({ type: 'ready' });
    assert.deepEqual(
      t.events().flatMap((e) => (e.type === 'text_delta' ? [e.text] : [])),
      ['one', 'two'],
    );
  });

  it('leaves an open preview in place', async () => {
    const t = setup();
    await t.optimizeWith('original', optimized);
    await t.send({ type: 'submit', text: '/usage' });
    assert.equal(t.phase(), 'awaiting_preview');
    await t.decide({ action: 'send', text: 'better' });
    assert.deepEqual(t.session.sent, ['better']);
  });

  it('shows zeros while resetting, and New Conversation clears the card', async () => {
    const t = setup();
    await t.running();
    t.session.end();
    await tick();
    await t.send({ type: 'submit', text: '/cost' });
    const gate = deferred();
    t.session.resetGate = gate.promise;
    const reset = t.send({ type: 'new_conversation' });
    await tick();
    await t.send({ type: 'submit', text: '/cost' });
    assert.deepEqual(cards(t).at(-1)!.metrics, zeros);
    gate.resolve();
    await reset;
    t.messages.length = 0;
    await t.send({ type: 'ready' });
    assert.equal(cards(t).length, 1);
    await t.send({ type: 'new_conversation' });
    t.messages.length = 0;
    await t.send({ type: 'ready' });
    assert.equal(cards(t).length, 0);
  });
});
