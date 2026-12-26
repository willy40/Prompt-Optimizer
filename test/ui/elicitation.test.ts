import { noFiles } from './noFiles';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ChatController } from '../../src/panel/controller';
import { elicitationContent, MAX_PENDING } from '../../src/panel/elicitation';
import { Transcript } from '../../src/panel/transcript';
import { parseWebviewMessage } from '../../src/panel/validate';
import { checkField, MAX_VALUE_LENGTH } from '../../src/shared/elicitation';
import { externalLink } from '../../src/shared/externalUrl';
import { cardWording, formatToolInput, networkHost, toolSummary } from '../../src/webview/format';
import type {
  AgentEvent,
  AgentSession,
  Elicitation,
  ElicitationField,
  ElicitationReply,
  HostMessage,
  PermissionBroker,
} from '../../src/types';

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

const field = (kind: ElicitationField['kind'], extra: Partial<ElicitationField> = {}): ElicitationField => ({
  name: 'f',
  title: 'F',
  required: false,
  kind,
  ...extra,
});

const value = (f: ElicitationField, raw: unknown) => checkField(f, raw);

describe('values of an MCP form', () => {
  const ok = (f: ElicitationField, raw: unknown, expected: unknown) => assert.deepEqual(value(f, raw), { value: expected }, String(raw));
  const bad = (f: ElicitationField, raw: unknown) => assert.equal(typeof value(f, raw).error, 'string', String(raw));
  const out = (f: ElicitationField, raw: unknown) => assert.deepEqual(value(f, raw), {}, String(raw));

  it('leaves empty optional fields out and requires the required ones', () => {
    for (const kind of ['string', 'number', 'integer'] as const) {
      out(field(kind), '  ');
      out(field(kind), undefined);
      bad(field(kind, { required: true }), ' ');
    }
    out(field('boolean'), undefined);
    ok(field('boolean', { required: true }), undefined, false);
    ok(field('boolean'), false, false);
    const choice = field('choice', { options: [{ value: 'a', label: 'A' }] });
    out(choice, '');
    bad({ ...choice, required: true }, undefined);
    const multi = field('multi', { options: [{ value: 'a', label: 'A' }] });
    out(multi, []);
    bad({ ...multi, required: true }, []);
    ok({ ...multi, required: true, minItems: 0 }, [], []);
  });

  it('converts numbers and checks bounds', () => {
    ok(field('number'), ' 2,5 ', 2.5);
    ok(field('number'), '-1e2', -100);
    ok(field('integer'), '7', 7);
    for (const raw of ['x', '1,2,3', '0x10', 'Infinity', '1e999', 7]) bad(field('number'), raw);
    bad(field('integer'), '1.5');
    bad(field('integer'), '9'.repeat(30));
    bad(field('number', { minimum: 3 }), '2');
    bad(field('number', { maximum: 3 }), '4');
    ok(field('number', { minimum: 3, maximum: 3 }), '3', 3);
  });

  it('checks text lengths and formats', () => {
    ok(field('string'), ' a ', ' a ');
    ok(field('string', { maxLength: 1 }), '😀', '😀');
    bad(field('string', { minLength: 3 }), 'ab');
    bad(field('string', { maxLength: 1 }), 'ab');
    bad(field('string'), 'x'.repeat(MAX_VALUE_LENGTH + 1));
    ok(field('string', { format: 'email' }), ' a@b.pl ', 'a@b.pl');
    bad(field('string', { format: 'email' }), 'a b@c');
    ok(field('string', { format: 'uri' }), 'https://example.com/x', 'https://example.com/x');
    bad(field('string', { format: 'uri' }), 'nope');
    ok(field('string', { format: 'date' }), '2028-02-29', '2028-02-29');
    bad(field('string', { format: 'date' }), '2026-02-29');
    ok(field('string', { format: 'date-time' }), '2026-01-31T14:30:00+01:00', '2026-01-31T14:30:00+01:00');
    bad(field('string', { format: 'date-time' }), '2026-01-31T14:30');
    bad(field('string', { format: 'date-time' }), '2026-13-31T14:30:00Z');
  });

  it('accepts only listed choices, within the limits', () => {
    const options = [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }];
    ok(field('choice', { options }), 'b', 'b');
    bad(field('choice', { options }), 'c');
    bad(field('choice', { options }), ['a']);
    ok(field('multi', { options }), ['b', 'a'], ['a', 'b']);
    bad(field('multi', { options }), ['c']);
    bad(field('multi', { options }), 'a');
    bad(field('multi', { options, minItems: 2 }), ['a']);
    bad(field('multi', { options, maxItems: 1 }), ['a', 'b']);
    bad(field('boolean'), 'true');
  });

  it('builds content with known keys only', () => {
    const fields = [field('integer', { name: 'n' }), field('string', { name: '__proto__' }), field('string', { name: 's' })];
    const content = elicitationContent(fields, JSON.parse('{"n":"3","__proto__":"p","s":"","extra":"x"}'))!;
    assert.deepEqual(Object.entries(content), [['n', 3], ['__proto__', 'p']]);
    assert.equal(elicitationContent(fields, { n: 'x' }), undefined);
    assert.deepEqual(elicitationContent([field('string', { name: 'constructor' })], {}), {});
  });

  it('checks the shape of the messages', () => {
    const message = { type: 'elicitation_submit', id: 'e', values: { a: 'x', b: true, c: ['y'] } };
    assert.deepEqual(parseWebviewMessage(message), message);
    for (const values of ['x', null, { a: 1 }, { a: [1] }, { a: {} }, { a: 'x'.repeat(MAX_VALUE_LENGTH + 1) }]) {
      assert.equal(parseWebviewMessage({ type: 'elicitation_submit', id: 'e', values }), undefined);
      assert.equal(parseWebviewMessage({ type: 'elicitation_draft', id: 'e', values }), undefined);
    }
    assert.equal(parseWebviewMessage({ type: 'elicitation_open' }), undefined);
    // The view cannot name a URL.
    assert.deepEqual(parseWebviewMessage({ type: 'elicitation_open', id: 'e', url: 'file:///x' }), { type: 'elicitation_open', id: 'e' });
  });
});

describe('URLs of an MCP server', () => {
  it('allows https and http on this computer', () => {
    assert.deepEqual(externalLink('https://a.example.com:8443/p?q=%26#h'), {
      href: 'https://a.example.com:8443/p?q=%26#h',
      scheme: 'https://',
      host: 'a.example.com:8443',
      rest: '/p?q=%26#h',
      punycode: false,
    });
    for (const url of ['http://localhost:3000/', 'http://127.0.0.1/', 'http://[::1]:8/']) assert.ok(externalLink(url), url);
  });

  it('shows punycode', () => {
    const link = externalLink('https://bücher.example/')!;
    assert.equal(link.punycode, true);
    assert.match(link.href, /^https:\/\/xn--/);
    assert.equal(externalLink('https://xn--bcher-kva.example/')!.punycode, true);
  });

  it('refuses other schemes, credentials and hidden characters', () => {
    const bad = [
      '', 'example.com', '//example.com', 'http://example.com/', 'http://localhost.evil.com/', 'file:///c:/x',
      'javascript:alert(1)', 'vscode://x/y', 'command:x', 'data:text/html,x', 'https:example.com',
      'https://user@example.com/', 'https://u:p@example.com/', 'https://example.com\\@evil.com/',
      'https://exa mple.com/', 'https://example.com/\n', 'https://example.com/‮x', 'https://ex​ample.com/',
      `https://example.com/${'a'.repeat(8000)}`,
    ];
    for (const url of bad) assert.equal(externalLink(url), undefined, JSON.stringify(url));
  });
});

describe('cards for the sandbox and plan mode', () => {
  it('names the host', () => {
    const wording = cardWording('SandboxNetworkAccess', { host: 'example.com' });
    assert.equal(wording.heading, 'Dostęp do sieci: example.com');
    assert.equal(wording.warning, undefined);
    assert.match(networkHost('SandboxNetworkAccess', { host: 'exаmple.com' })!.warning!, /xn--/);
    assert.match(networkHost('SandboxNetworkAccess', { host: 'xn--bcher-kva.de' })!.warning!, /Punycode/);
    assert.match(networkHost('SandboxNetworkAccess', { host: 'a​.com' })!.host, /\\u200b/);
  });

  it('falls back to the generic card for anything else', () => {
    for (const input of [{}, { host: 1 }, { host: '' }, { host: 'a b' }, { host: 'a/b' }, { host: 'u@a' }, { host: 'a', port: 1 }]) {
      assert.equal(cardWording('SandboxNetworkAccess', input).heading, 'Zgoda na narzędzie: SandboxNetworkAccess');
      assert.ok(formatToolInput('SandboxNetworkAccess', input).length);
    }
  });

  it('reads EnterPlanMode without empty JSON', () => {
    assert.deepEqual(formatToolInput('EnterPlanMode', {}), []);
    assert.equal(toolSummary({}, 'EnterPlanMode'), 'Przejście w tryb planowania');
    assert.equal(cardWording('EnterPlanMode', {}).allow, 'Przejdź do planowania');
    assert.equal(formatToolInput('EnterPlanMode', { x: 1 }).length, 1);
  });
});

describe('retracted messages in the transcript', () => {
  it('drops tool rows and the replaced text', () => {
    const log = new Transcript();
    const add = (event: AgentEvent) => log.add({ type: 'agent_event', event });
    add({ type: 'text_delta', text: 'keep refused' });
    add({ type: 'tool_start', toolUseId: 't', toolName: 'Bash', input: {} });
    add({ type: 'tool_end', toolUseId: 't', isError: false });
    add({ type: 'text_delta', text: 'gone' });
    add({ type: 'retract', text: ' refused', toolUseIds: ['t'] });
    add({ type: 'retract', text: 'gone', toolUseIds: [] });
    assert.deepEqual(log.messages(), [{ type: 'agent_event', event: { type: 'text_delta', text: 'keep' } }]);
  });
});

const SECRET = 'very-private-value';
const form: Elicitation = {
  id: 'e1',
  server: 'srv',
  message: 'm',
  mode: 'form',
  fields: [field('string', { name: 'a', required: true }), field('integer', { name: 'n' })],
};
const link: Elicitation = {
  id: 'u1',
  server: 'srv',
  message: 'm',
  mode: 'url',
  url: 'https://example.com/',
  link: externalLink('https://example.com/')!,
};

async function setup(open: (url: string) => Promise<boolean> = async () => true) {
  let broker!: PermissionBroker;
  let listener: (event: AgentEvent) => void = () => {};
  let finish = () => {};
  const session = {
    send: () => new Promise<void>((resolve) => (finish = resolve)),
    interrupt: async () => {},
    reset: async () => {},
    getUsage: async () => undefined,
    getCommands: async () => [],
    onEvent: (next: (event: AgentEvent) => void) => {
      listener = next;
      return () => {};
    },
    dispose: () => {},
  } as unknown as AgentSession;
  const opened: string[] = [];
  const controller = new ChatController({
    optimizer: { optimize: async () => ({ kind: 'skipped', reason: 'disabled' }) },
    createSession: (given) => {
      broker = given;
      return session;
    },
    initialModel: 'sonnet',
    getAutoSend: () => false,
    getOptimizerEnabled: () => false,
    setOptimizerEnabled: async () => {},
    getEditorContext: () => undefined,
    getContextEnabled: () => false,
    setContextEnabled: async () => {},
    files: noFiles,
    openExternal: async (url) => {
      opened.push(url);
      return open(url);
    },
  });
  let posted: HostMessage[] = [];
  const view = () => {
    posted = [];
    return controller.attach((message) => posted.push(message));
  };
  const detach = view();
  await controller.handle({ type: 'ready' });
  await tick();
  const elicit = (request: Elicitation = form, signal = new AbortController().signal) => broker.elicit!(request, signal);
  const run = async () => {
    void controller.handle({ type: 'submit', text: 'go' });
    await tick();
  };
  const of = <T extends HostMessage['type']>(type: T) =>
    posted.filter((message): message is Extract<HostMessage, { type: T }> => message.type === type);
  return {
    controller, elicit, run, of, view, detach, opened,
    posted: () => posted,
    notes: () => of('note').map((message) => message.text),
    end: () => {
      listener({ type: 'turn_end', reason: 'completed' });
      finish();
    },
    emit: (event: AgentEvent) => listener(event),
  };
}

describe('MCP cards in the panel', () => {
  it('shows a request outside a turn, validates again and keeps values out of the log', async () => {
    const t = await setup();
    const reply = t.elicit();
    assert.deepEqual(t.of('elicitation_request')[0]!.request, form);
    await t.controller.handle({ type: 'elicitation_submit', id: 'e1', values: { a: SECRET, n: 'x' } });
    assert.equal(t.of('elicitation_request')[1]!.error, 'Popraw zaznaczone pola.');
    await t.controller.handle({ type: 'elicitation_submit', id: 'e1', values: { a: SECRET, n: '4', z: 'no' } });
    assert.deepEqual(await reply, { action: 'accept', content: { a: SECRET, n: 4 } });
    assert.deepEqual(t.notes(), ['Wysłano dane do serwera „srv”.']);
    // Also not in what a new view gets.
    t.view();
    await t.controller.handle({ type: 'ready' });
    assert.equal(JSON.stringify(t.posted()).includes(SECRET), false);
    assert.equal(t.of('elicitation_request').length, 0);
  });

  it('restores a pending form with its draft, without it reaching the transcript', async () => {
    const t = await setup();
    void t.elicit();
    await t.controller.handle({ type: 'elicitation_draft', id: 'e1', values: { a: SECRET } });
    t.view();
    await t.controller.handle({ type: 'ready' });
    assert.deepEqual(t.of('elicitation_request')[0]!.draft, { a: SECRET });
    const log = t.posted().filter((message) => message.type !== 'elicitation_request');
    assert.equal(JSON.stringify(log).includes(SECRET), false);
  });

  it('survives the end of a turn, declines, and cancels', async () => {
    const t = await setup();
    await t.run();
    const background = t.elicit();
    t.end();
    await tick();
    await t.controller.handle({ type: 'elicitation_decline', id: 'e1' });
    assert.deepEqual(await background, { action: 'decline' });
    assert.deepEqual(t.notes(), ['Odrzucono prośbę serwera „srv”.']);

    await t.run();
    const stopped = t.elicit();
    await t.controller.handle({ type: 'stop' });
    assert.deepEqual(await stopped, { action: 'cancel' });
    t.end();
    await tick();

    const aborted = new AbortController();
    const byAbort = t.elicit(form, aborted.signal);
    aborted.abort();
    assert.deepEqual(await byAbort, { action: 'cancel' });

    const dropped = t.elicit();
    await t.controller.newConversation();
    assert.deepEqual(await dropped, { action: 'cancel' });
    // The new conversation can be asked before its first message.
    const fresh = t.elicit();
    t.detach();
    assert.deepEqual(await fresh, { action: 'cancel' });
    assert.deepEqual(await t.elicit(), { action: 'cancel' });
  });

  it('keeps the card while moving between views, and limits their number', async () => {
    const t = await setup();
    const replies = Array.from({ length: MAX_PENDING }, (_, i) => t.elicit({ ...form, id: `e${i}` }));
    assert.deepEqual(await t.elicit({ ...form, id: 'more' }), { action: 'cancel' });
    t.view();
    await t.controller.handle({ type: 'ready' });
    assert.equal(t.of('elicitation_request').length, MAX_PENDING);
    t.controller.dispose();
    for (const reply of replies) assert.deepEqual(await reply, { action: 'cancel' });
  });

  it('opens a URL only on the click, and accepts when it was opened', async () => {
    let result = false;
    const t = await setup(async () => result);
    const reply = t.elicit(link);
    assert.deepEqual(t.opened, []);
    await t.controller.handle({ type: 'elicitation_submit', id: 'u1', values: {} });
    await t.controller.handle({ type: 'elicitation_open', id: 'u1' });
    assert.equal(t.of('elicitation_request').at(-1)!.error, 'Nie otwarto strony w przeglądarce.');
    result = true;
    await t.controller.handle({ type: 'elicitation_open', id: 'u1' });
    assert.deepEqual(await reply, { action: 'accept' });
    assert.deepEqual(t.opened, ['https://example.com/', 'https://example.com/']);
    assert.deepEqual(t.notes(), ['Otwarto w przeglądarce stronę serwera „srv”.']);
  });

  it('never opens a refused URL, and hides errors of the browser', async () => {
    const t = await setup(async () => {
      throw new Error(SECRET);
    });
    const { link: _, ...refused } = link as Extract<Elicitation, { mode: 'url' }>;
    void t.elicit(refused);
    await t.controller.handle({ type: 'elicitation_open', id: 'u1' });
    assert.deepEqual(t.opened, []);
    void t.elicit({ ...link, id: 'u2' });
    await t.controller.handle({ type: 'elicitation_open', id: 'u2' });
    assert.equal(JSON.stringify(t.posted()).includes(SECRET), false);
  });

  it('shows a note of the agent also before the first message', async () => {
    const t = await setup();
    t.emit({ type: 'note', text: 'n' });
    assert.deepEqual(t.of('agent_event').map((message) => message.event), [{ type: 'note', text: 'n' }]);
  });
});
