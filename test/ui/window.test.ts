import { noFiles } from './noFiles';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { ChatController } from '../../src/panel/controller';
import { ChatHost, WINDOW_VIEW_TYPE, type Page, type WindowView } from '../../src/panel/chatHost';
import { renderHtml, renderPlaceholder } from '../../src/panel/html';
import { parseWebviewMessage } from '../../src/panel/validate';
import type { AgentEvent, AgentSession, HostMessage, OptimizeOutcome, PermissionBroker } from '../../src/types';

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

class FakeView implements WindowView {
  pages: Page[] = [];
  /** Messages since the last render: a new page starts empty. */
  messages: HostMessage[] = [];
  reveals = 0;
  disposed = false;
  private message: (message: unknown) => void = () => {};
  private disposers: (() => void)[] = [];

  render(page: Page) {
    this.pages.push(page);
    this.messages = [];
  }
  post(message: HostMessage) {
    if (!this.disposed) this.messages.push(message);
  }
  onMessage(listener: (message: unknown) => void) {
    this.message = listener;
  }
  onDispose(listener: () => void) {
    this.disposers.push(listener);
  }
  reveal() {
    this.reveals++;
  }
  close() {
    if (this.disposed) return;
    this.disposed = true;
    for (const listener of this.disposers) listener();
  }
  async send(message: unknown) {
    this.message(message);
    await tick();
    await tick();
  }
  of<T extends HostMessage['type']>(type: T) {
    return this.messages.filter((m): m is Extract<HostMessage, { type: T }> => m.type === type);
  }
}

function setup(options: { move?: () => Promise<void>; focus?: (resolve: () => void) => void } = {}) {
  let broker!: PermissionBroker;
  let listener: (event: AgentEvent) => void = () => {};
  const sent: string[] = [];
  let interrupts = 0;
  let outcome: Promise<OptimizeOutcome> = Promise.resolve({ kind: 'skipped', reason: 'short' });
  const session: AgentSession = {
    send: (prompt) => {
      sent.push(prompt);
      return new Promise<void>(() => {});
    },
    interrupt: async () => void interrupts++,
    reset: async () => {},
    setModel: async () => {},
    setPermissionMode: async (mode) => mode,
    getUsage: async () => undefined,
    getMetrics: () => ({ costUsd: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0 }),
    listConversations: async () => [],
    loadConversation: async () => {
      throw new Error('not used');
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
    optimizer: { optimize: () => outcome },
    createSession: (permissionBroker) => {
      broker = permissionBroker;
      return session;
    },
    initialModel: 'sonnet',
    getAutoSend: () => false,
    getOptimizerEnabled: () => true,
    setOptimizerEnabled: async () => {},
    getEditorContext: () => undefined,
    getContextEnabled: () => false,
    setContextEnabled: async () => {},
  });
  const windows: FakeView[] = [];
  const sidebar = new FakeView();
  let focused = 0;
  const host: ChatHost = new ChatHost({
    controller,
    createWindow: () => {
      const view = new FakeView();
      windows.push(view);
      return view;
    },
    moveToWindow: options.move ?? (async () => {}),
    focusSidebar: async () => {
      focused++;
      options.focus?.(() => host.setSidebar(sidebar));
    },
    sidebarTimeoutMs: 20,
  });
  const window = () => windows.at(-1)!;
  const emit = (event: AgentEvent) => listener(event);
  const ask = (id = 'p1') =>
    broker.request({ id, toolName: 'Bash', input: {}, canAlwaysAllow: false, defaultToNo: false }, new AbortController().signal);
  const rewrite = (next: Promise<OptimizeOutcome>) => (outcome = next);
  const counts = () => ({ interrupts, focused });
  return { host, controller, sidebar, windows, window, emit, ask, sent, rewrite, counts };
}

/** A view in the sidebar, with its page loaded. */
async function inSidebar(options?: Parameters<typeof setup>[0]) {
  const t = setup(options);
  t.host.setSidebar(t.sidebar);
  await t.sidebar.send({ type: 'ready' });
  return t;
}

describe('detached window', () => {
  it('keeps pending approvals and the running turn across both switches', async () => {
    const t = await inSidebar();
    await t.sidebar.send({ type: 'submit', text: 'hi' });
    t.emit({ type: 'text_delta', text: 'Od' });
    let decision: string | undefined;
    void t.ask().then((value) => (decision = value));
    await t.sidebar.send({ type: 'open_in_window' });
    assert.deepEqual([t.sidebar.pages.at(-1), t.window().pages], ['placeholder', ['window']]);
    await t.window().send({ type: 'ready' });
    t.emit({ type: 'text_delta', text: 'powiedź' });
    assert.equal(t.window().of('state').at(-1)?.state.phase, 'running');
    assert.equal(t.window().of('permission_request').length, 1);
    assert.equal(t.sidebar.messages.length, 0);

    t.window().close();
    assert.equal(t.sidebar.pages.at(-1), 'sidebar');
    await t.sidebar.send({ type: 'ready' });
    assert.deepEqual(
      t.sidebar.of('agent_event').map((m) => m.event),
      [{ type: 'text_delta', text: 'Odpowiedź' }],
    );
    assert.equal(decision, undefined);
    await t.sidebar.send({ type: 'permission_decision', id: 'p1', decision: 'allow' });
    assert.equal(decision, 'allow');
    assert.deepEqual([t.sent, t.counts().interrupts], [['hi'], 0]);
  });

  it('gives a full view without duplicates when the page is recreated mid-stream', async () => {
    const t = await inSidebar();
    await t.host.openWindow();
    await t.window().send({ type: 'ready' });
    await t.window().send({ type: 'submit', text: 'hi' });
    t.emit({ type: 'text_delta', text: 'a' });
    void t.ask();
    // Moving the panel reloads it: the script reports ready again.
    t.window().messages = [];
    await t.window().send({ type: 'ready' });
    t.emit({ type: 'text_delta', text: 'b' });
    assert.equal(t.window().messages[0]?.type, 'conversation_reset');
    assert.equal(t.window().of('user_message').length, 1);
    assert.equal(t.window().of('permission_request').length, 1);
    assert.equal(t.window().of('agent_event').map((m) => (m.event.type === 'text_delta' ? m.event.text : '')).join(''), 'ab');
  });

  it('carries the draft and the edited preview both ways, also on X', async () => {
    const t = await inSidebar();
    t.rewrite(Promise.resolve({ kind: 'optimized', text: 'better' }));
    await t.sidebar.send({ type: 'submit', text: 'worse text' });
    const id = t.sidebar.of('preview')[0]!.id;
    await t.sidebar.send({ type: 'draft', draft: 'next', preview: { id, text: 'better edited' } });
    await t.host.openWindow();
    // A saved state of the new page does not override the host.
    await t.window().send({ type: 'ready', draft: 'old' });
    assert.deepEqual(t.window().of('draft'), [{ type: 'draft', draft: 'next', preview: { id, text: 'better edited' } }]);
    const types = t.window().messages.map((m) => m.type);
    assert.ok(types.indexOf('draft') < types.indexOf('preview'));

    await t.window().send({ type: 'draft', draft: '', preview: { id, text: 'window edit' } });
    t.window().close();
    await t.sidebar.send({ type: 'ready', draft: 'stale' });
    assert.deepEqual(t.sidebar.of('draft'), [{ type: 'draft', draft: '', preview: { id, text: 'window edit' } }]);
  });

  it('adopts the saved draft of a page when it knows none', async () => {
    const t = setup();
    t.host.setSidebar(t.sidebar);
    await t.sidebar.send({ type: 'ready', draft: 'kept over reload' });
    await t.host.openWindow();
    await t.window().send({ type: 'ready' });
    assert.equal(t.window().of('draft')[0]?.draft, 'kept over reload');
  });

  it('hands over the message being optimized, for Stop', async () => {
    const t = await inSidebar();
    t.rewrite(new Promise(() => {}));
    await t.sidebar.send({ type: 'draft', draft: '' });
    await t.sidebar.send({ type: 'submit', text: 'long message' });
    await t.host.openWindow();
    await t.window().send({ type: 'ready' });
    assert.equal(t.window().of('draft')[0]?.submitted, 'long message');
  });

  it('ignores the inactive view, except the placeholder buttons', async () => {
    const t = await inSidebar();
    await t.host.openWindow();
    await t.window().send({ type: 'ready' });
    await t.sidebar.send({ type: 'submit', text: 'from the old page' });
    await t.sidebar.send({ type: 'draft', draft: 'old' });
    await t.sidebar.send({ type: 'ready' });
    assert.deepEqual([t.sent, t.sidebar.messages, t.window().of('draft')], [[], [], []]);

    await t.sidebar.send({ type: 'show_window' });
    assert.equal(t.window().reveals, 1);
    await t.sidebar.send({ type: 'attach_back' });
    assert.equal(t.window().disposed, true);
    assert.equal(t.sidebar.pages.at(-1), 'sidebar');
    assert.equal(t.counts().focused, 1);
    await t.window().send({ type: 'submit', text: 'from the closed window' });
    assert.deepEqual(t.sent, []);
  });

  it('only reveals the window on a second open', async () => {
    const t = await inSidebar();
    await t.host.openWindow();
    await t.host.openWindow();
    assert.deepEqual([t.windows.length, t.window().reveals], [1, 1]);
  });

  it('stays usable as a tab when the move fails', async () => {
    const t = await inSidebar({
      move: async () => {
        throw new Error('no such command');
      },
    });
    await t.host.openWindow();
    await t.window().send({ type: 'ready' });
    await t.window().send({ type: 'submit', text: 'hi' });
    assert.deepEqual(t.sent, ['hi']);
  });

  it('denies approvals when the window closes and there is no sidebar', async () => {
    const t = setup();
    await t.host.openWindow();
    await t.window().send({ type: 'ready' });
    await t.window().send({ type: 'submit', text: 'hi' });
    const decision = t.ask();
    t.window().close();
    assert.equal(await decision, 'deny');
    assert.equal(t.counts().focused, 0);
    t.host.setSidebar(t.sidebar);
    assert.equal(t.sidebar.pages.at(-1), 'sidebar');
  });

  it('shows the placeholder in a sidebar opened after the window', async () => {
    const t = setup();
    await t.host.openWindow();
    t.host.setSidebar(t.sidebar);
    assert.deepEqual(t.sidebar.pages, ['placeholder']);
  });

  it('opens a missing sidebar for "Przywróć tutaj" and keeps approvals', async () => {
    const t = setup({ focus: (resolve) => void setTimeout(resolve, 5) });
    await t.host.openWindow();
    await t.window().send({ type: 'ready' });
    await t.window().send({ type: 'submit', text: 'hi' });
    let decision: string | undefined;
    void t.ask().then((value) => (decision = value));
    await t.host.attachBack();
    await t.sidebar.send({ type: 'ready' });
    assert.equal(t.sidebar.pages.at(-1), 'sidebar');
    assert.equal(t.sidebar.of('permission_request').length, 1);
    assert.equal(decision, undefined);
  });

  it('denies approvals when the sidebar never appears', async () => {
    const t = setup();
    await t.host.openWindow();
    await t.window().send({ type: 'ready' });
    await t.window().send({ type: 'submit', text: 'hi' });
    const decision = t.ask();
    await t.host.attachBack();
    assert.equal(await decision, 'deny');
  });

  it('closes the window with the extension', async () => {
    const t = await inSidebar();
    await t.host.openWindow();
    t.host.dispose();
    assert.equal(t.window().disposed, true);
  });

  it('is activated to close a restored window', async () => {
    const manifest = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
    assert.ok(manifest.activationEvents.includes(`onWebviewPanel:${WINDOW_VIEW_TYPE}`));
  });

  it('validates the new messages', () => {
    for (const type of ['open_in_window', 'show_window', 'attach_back']) {
      assert.deepEqual(parseWebviewMessage({ type, x: 1 }), { type });
    }
    assert.deepEqual(parseWebviewMessage({ type: 'ready', draft: 1 }), { type: 'ready' });
    assert.deepEqual(parseWebviewMessage({ type: 'draft', draft: 'a', preview: { id: 'p', text: 't', x: 1 } }), {
      type: 'draft',
      draft: 'a',
      preview: { id: 'p', text: 't' },
    });
    assert.deepEqual(parseWebviewMessage({ type: 'draft', draft: '', preview: { id: 1 } }), { type: 'draft', draft: '' });
    assert.equal(parseWebviewMessage({ type: 'draft' }), undefined);
  });

  it('renders the button for its place and a placeholder under the same CSP', () => {
    const params = { styleUri: 's.css', cspSource: 'src', nonce: 'n1' };
    assert.match(renderHtml({ ...params, scriptUri: 'm.js' }), /id="open-window"[^>]*aria-label="Otwórz w osobnym oknie"/);
    assert.match(renderHtml({ ...params, scriptUri: 'm.js', detached: true }), /id="attach-back"/);
    const placeholder = renderPlaceholder(params);
    assert.match(placeholder, /default-src 'none'; style-src src; script-src 'nonce-n1';/);
    assert.match(placeholder, /Czat jest w osobnym oknie/);
    assert.match(placeholder, /<script nonce="n1">/);
    assert.doesNotMatch(placeholder, / style=| on[a-z]+=/);
  });
});
