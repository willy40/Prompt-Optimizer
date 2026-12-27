import { noFiles } from './noFiles';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ChatController, type ChatControllerDeps } from '../../src/panel/controller';
import { parseWebviewMessage } from '../../src/panel/validate';
import type { AgentSession, HostMessage, WebviewMessage } from '../../src/types';

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function setup(options: { last?: boolean; presets?: boolean } = {}) {
  const state = {
    names: ['a.md', 'b.md'],
    selected: undefined as string | undefined,
    list: undefined as (() => Promise<string[]>) | undefined,
    sessions: 0,
  };
  const picks: (string | undefined)[] = [];
  const presets: ChatControllerDeps['presets'] = {
    list: () => state.list?.() ?? Promise.resolve(state.names),
    selected: () => state.selected,
    select: (name) => {
      picks.push(name);
      state.selected = name;
    },
  };
  const controller = new ChatController({
    files: noFiles,
    optimizer: { optimize: async () => ({ kind: 'skipped', reason: 'short' }) },
    createSession: () => {
      state.sessions++;
      return {
        onEvent: () => () => {},
        listConversations: () => new Promise(() => {}),
        getUsage: async () => undefined,
        getCommands: async () => [],
        dispose: () => {},
      } as unknown as AgentSession;
    },
    ...(options.last ? { lastConversation: { enabled: () => true, get: () => 'x', set: () => {}, timeoutMs: 1 } } : {}),
    ...(options.presets === false ? {} : { presets }),
    initialModel: 'haiku',
    getAutoSend: () => false,
    getOptimizerEnabled: () => true,
    setOptimizerEnabled: async () => {},
    getEditorContext: () => undefined,
    getContextEnabled: () => false,
    setContextEnabled: async () => {},
  });
  const messages: HostMessage[] = [];
  controller.attach((message) => messages.push(message));
  const send = async (message: WebviewMessage) => {
    void controller.handle(message);
    await tick();
    await tick();
  };
  const sentPresets = () => messages.filter((m) => m.type === 'presets');
  return { controller, state, picks, messages, send, sentPresets };
}

/** A listing that answers when the test says so. */
function held() {
  const waiting: ((names: string[]) => void)[] = [];
  return { waiting, list: () => new Promise<string[]>((resolve) => waiting.push(resolve)) };
}

describe('preset messages', () => {
  it('accepts a request and a pick with or without a name', () => {
    assert.deepEqual(parseWebviewMessage({ type: 'presets_request', extra: 1 }), { type: 'presets_request' });
    assert.deepEqual(parseWebviewMessage({ type: 'set_preset' }), { type: 'set_preset' });
    assert.deepEqual(parseWebviewMessage({ type: 'set_preset', name: 'a.md' }), { type: 'set_preset', name: 'a.md' });
    for (const name of ['', null, 1, ['a'], 'x'.repeat(256)]) {
      assert.equal(parseWebviewMessage({ type: 'set_preset', name }), undefined);
    }
  });
});

describe('presets', () => {
  it('are sent on ready with the remembered pick', async () => {
    const t = setup();
    t.state.selected = 'b.md';
    await t.send({ type: 'ready' });
    assert.deepEqual(t.sentPresets(), [{ type: 'presets', names: ['a.md', 'b.md'], selected: 'b.md' }]);
  });

  it('are sent on ready while the last conversation loads', async () => {
    const t = setup({ last: true });
    await t.send({ type: 'ready' });
    assert.deepEqual(t.sentPresets(), [{ type: 'presets', names: ['a.md', 'b.md'] }]);
    t.controller.dispose();
  });

  it('do not start Claude, and are not sent without the dependency', async () => {
    const t = setup();
    await t.send({ type: 'presets_request' });
    await t.send({ type: 'set_preset', name: 'a.md' });
    assert.equal(t.state.sessions, 0);

    const bare = setup({ presets: false });
    await bare.send({ type: 'ready' });
    await bare.send({ type: 'presets_request' });
    await bare.send({ type: 'set_preset', name: 'a.md' });
    assert.deepEqual(bare.sentPresets(), []);
  });

  it('forgets a pick that has vanished', async () => {
    const t = setup();
    t.state.selected = 'gone.md';
    await t.send({ type: 'presets_request' });
    assert.deepEqual(t.picks, [undefined]);
    assert.deepEqual(t.sentPresets(), [{ type: 'presets', names: ['a.md', 'b.md'] }]);
  });

  it('selects a listed name or the default, and refuses an unknown one', async () => {
    const t = setup();
    await t.send({ type: 'set_preset', name: 'a.md' });
    await t.send({ type: 'set_preset', name: 'nope.md' });
    assert.deepEqual(t.picks, ['a.md']);
    assert.deepEqual(t.sentPresets().at(-1), { type: 'presets', names: ['a.md', 'b.md'], selected: 'a.md' });
    await t.send({ type: 'set_preset' });
    assert.deepEqual(t.picks, ['a.md', undefined]);
    assert.deepEqual(t.sentPresets().at(-1), { type: 'presets', names: ['a.md', 'b.md'] });
  });

  it('does not let an older listing overwrite a newer one or undo a pick', async () => {
    const t = setup();
    const listing = held();
    t.state.list = listing.list;
    await t.send({ type: 'presets_request' });
    await t.send({ type: 'set_preset', name: 'new.md' });
    listing.waiting[0]!(['a.md']);
    await tick();
    listing.waiting[1]!(['a.md', 'new.md']);
    await tick();
    assert.equal(t.state.selected, 'new.md');
    assert.deepEqual(t.sentPresets(), [{ type: 'presets', names: ['a.md', 'new.md'], selected: 'new.md' }]);
  });

  it('treats a failed listing as an empty one and goes on', async () => {
    const t = setup();
    t.state.selected = 'a.md';
    t.state.list = () => Promise.reject(new Error('EACCES'));
    await t.send({ type: 'presets_request' });
    assert.deepEqual(t.sentPresets(), [{ type: 'presets', names: [] }]);
    t.state.list = undefined;
    await t.send({ type: 'presets_request' });
    assert.deepEqual(t.sentPresets().at(-1), { type: 'presets', names: ['a.md', 'b.md'] });
  });
});
