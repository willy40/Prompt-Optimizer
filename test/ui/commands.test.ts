import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cleanCommands, MAX_COMMANDS, MAX_DESCRIPTION, MAX_HINT, MAX_NAME } from '../../src/panel/commands';
import { ChatController } from '../../src/panel/controller';
import { parseWebviewMessage } from '../../src/panel/validate';
import { isCostCommand, isMcpPanelCommand, isSlashCommand, OWN_COMMANDS, resumeSearch } from '../../src/shared/slash';
import {
  commandAt,
  insertCommand,
  keepSelection,
  mergeCommands,
  rankCommands,
  sendsAsTyped,
} from '../../src/webview/commands';
import type { AgentEvent, AgentSession, HostMessage, SlashCommandInfo } from '../../src/types';
import { noFiles } from './noFiles';

const command = (name: string, extra: Partial<SlashCommandInfo> = {}): SlashCommandInfo => ({
  name,
  description: '',
  argumentHint: '',
  ...extra,
});

/** `|` marks the caret. */
const at = (marked: string) => commandAt(marked.replace('|', ''), marked.indexOf('|'));

describe('command token', () => {
  it('is a leading slash with the caret inside', () => {
    assert.deepEqual(at('/|'), { start: 0, query: '', typed: '' });
    assert.deepEqual(at('  /re|'), { start: 2, query: 're', typed: 're' });
    assert.deepEqual(at('\n/co|st'), { start: 1, query: 'co', typed: 'cost' });
    assert.deepEqual(at('/a:b-c_d|'), { start: 0, query: 'a:b-c_d', typed: 'a:b-c_d' });
  });

  it('is not a later slash, a path, a finished command or a caret before it', () => {
    for (const text of ['src/main.c|', 'see /re|', 'a\n/re|', '/src/main.c|', '/src|/main.c', '//x|', '/re |', '/re\n|', '/re| x', '|/re', '|']) {
      assert.equal(at(text), undefined, text);
    }
  });

  it('is replaced with the name and a space', () => {
    assert.deepEqual(insertCommand('  /re', at('  /re|')!, 'resume'), { text: '  /resume ', caret: 10 });
    assert.deepEqual(insertCommand('/cost', at('/co|st')!, 'usage'), { text: '/usage ', caret: 7 });
  });
});

describe('own commands', () => {
  it('are matched by every name the suggestions offer', () => {
    const matches = { mcp: isMcpPanelCommand, usage: isCostCommand, resume: (text: string) => resumeSearch(text) !== undefined };
    for (const [key, { name, aliases }] of Object.entries(OWN_COMMANDS)) {
      for (const each of [name, ...aliases]) {
        assert.ok(matches[key as keyof typeof matches](`/${each}`), each);
        assert.ok(isSlashCommand(`/${each} `), each);
      }
    }
  });

  it('come first and replace rows with the same name or alias', () => {
    const merged = mergeCommands([
      command('compact'),
      command('usage', { aliases: ['cost', 'stats'] }),
      command('again', { aliases: ['continue'] }),
      command('MCP'),
      command('compact', { description: 'twice' }),
    ]);
    assert.deepEqual(merged.map((c) => c.name), ['mcp', 'resume', 'usage', 'compact']);
    assert.equal(merged[3]!.description, '');
    assert.deepEqual(mergeCommands([]).map((c) => c.name), ['mcp', 'resume', 'usage']);
  });
});

describe('ranking', () => {
  const list = [
    command('about', { description: 'RE in the description' }),
    command('core'),
    command('plugin:release'),
    command('review'),
    command('re'),
    command('other', { aliases: ['rewind'] }),
    command('none'),
  ];
  const names = (query: string) => rankCommands(list, query).map((m) => m.command.name);

  it('orders exact, prefix, part, substring and description', () => {
    assert.deepEqual(names('RE'), ['re', 'review', 'other', 'plugin:release', 'core', 'about']);
  });

  it('shows everything in order for a bare slash', () => {
    assert.deepEqual(names(''), list.map((c) => c.name));
  });

  it('names the alias that matched', () => {
    assert.deepEqual(rankCommands(list, 'rewi').map((m) => [m.command.name, m.alias]), [['other', 'rewind']]);
    assert.equal(rankCommands([command('cost', { aliases: ['costs'] })], 'cos')[0]!.alias, undefined);
    assert.equal(rankCommands([command('usage', { aliases: ['cost'] })], 'cost')[0]!.alias, 'cost');
  });

  it('matches parts after a hyphen or underscore', () => {
    const parts = [command('xab'), command('a-ab'), command('a_ab')];
    assert.deepEqual(rankCommands(parts, 'ab').map((m) => m.command.name), ['a-ab', 'a_ab', 'xab']);
  });
});

describe('Enter on the list', () => {
  const list = mergeCommands([command('compact')]);

  it('sends an exact name or alias', () => {
    for (const text of ['/compact|', '/cost|', '/usage|', '/co|st']) assert.ok(sendsAsTyped(list, at(text)!, false), text);
  });

  it('completes a partial or differently written one, or after moving', () => {
    for (const text of ['/comp|', '/|', '/Compact|']) assert.ok(!sendsAsTyped(list, at(text)!, false), text);
    assert.ok(!sendsAsTyped(list, at('/compact|')!, true));
  });
});

describe('a replaced list', () => {
  it('keeps the selection on its command', () => {
    const before = rankCommands(mergeCommands([command('rewind')]), 're');
    const after = rankCommands(mergeCommands([command('re'), command('rewind')]), 're');
    const selected = before[1]!.command.name;
    assert.equal(after[keepSelection(after, selected)]!.command.name, selected);
    assert.equal(keepSelection(after, 'gone'), 0);
    assert.equal(keepSelection([], undefined), 0);
  });
});

describe('cleaning in the host', () => {
  it('caps and flattens texts', () => {
    const [cleaned] = cleanCommands([
      command('a', { description: `x\n\ty ${'z'.repeat(5000)}`, argumentHint: 'h'.repeat(500) }),
    ]);
    assert.equal(cleaned!.description.length, MAX_DESCRIPTION);
    assert.ok(cleaned!.description.startsWith('x y z'));
    assert.ok(cleaned!.description.endsWith('…'));
    assert.equal(cleaned!.argumentHint.length, MAX_HINT);
  });

  it('drops names that would not be sent as a command, and limits the count', () => {
    const bad = ['a b', 'a.b', '/a', '', 'a\u202e', 'n'.repeat(MAX_NAME + 1)].map((name) => command(name));
    assert.deepEqual(cleanCommands(bad), []);
    assert.deepEqual(cleanCommands([command('s:p (MCP)', { aliases: ['ok', 'not ok'] })]), [
      command('s:p (MCP)', { aliases: ['ok'] }),
    ]);
    const many = Array.from({ length: MAX_COMMANDS + 5 }, (_, i) => command(`c${i}`));
    assert.equal(cleanCommands(many).length, MAX_COMMANDS);
  });
});

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function setup(createError?: string) {
  const reads: { resolve(list: SlashCommandInfo[]): void; reject(error: Error): void }[] = [];
  let listener: (event: AgentEvent) => void = () => {};
  let created = 0;
  const session = {
    getCommands: () => new Promise<SlashCommandInfo[]>((resolve, reject) => reads.push({ resolve, reject })),
    getUsage: async () => undefined,
    onEvent: (next: (event: AgentEvent) => void) => {
      listener = next;
      return () => {};
    },
    reset: async () => {},
    dispose() {},
  } as unknown as AgentSession;
  const controller = new ChatController({
    files: noFiles,
    optimizer: { optimize: async () => ({ kind: 'skipped', reason: 'slash' }) },
    createSession() {
      if (createError) throw new Error(createError);
      created++;
      return session;
    },
    initialModel: 'sonnet',
    getAutoSend: () => false,
    getOptimizerEnabled: () => true,
    setOptimizerEnabled: async () => {},
    getEditorContext: () => undefined,
    getContextEnabled: () => true,
    setContextEnabled: async () => {},
  });
  const messages: HostMessage[] = [];
  controller.attach((message) => messages.push(message));
  const sent = () => messages.flatMap((m) => (m.type === 'commands' ? [m.commands.map((c) => c.name)] : []));
  const ask = async () => {
    void controller.handle({ type: 'commands_request' });
    await tick();
  };
  return { controller, messages, reads, sent, ask, push: (event: AgentEvent) => listener(event), created: () => created };
}

describe('commands in the panel', () => {
  it('are read when the view is ready and sent again to a new view only', async () => {
    const t = setup();
    await t.controller.handle({ type: 'ready' });
    await tick();
    t.reads[0]!.resolve([command('a')]);
    await tick();
    await t.ask();
    t.reads[1]!.resolve([command('a')]);
    await tick();
    assert.deepEqual(t.sent(), [['a']]);
    await t.controller.handle({ type: 'ready' });
    assert.deepEqual(t.sent(), [['a'], ['a']]);
    assert.equal(t.created(), 1);
  });

  it('take a pushed list before the first message, and drop the older read that arrives late', async () => {
    const t = setup();
    await t.ask();
    t.push({ type: 'commands_changed', commands: [command('new')] });
    t.reads[0]!.resolve([command('old')]);
    await tick();
    assert.deepEqual(t.sent(), [['new']]);
    assert.ok(!t.messages.some((m) => m.type === 'agent_event'));
  });

  it('keep the newest of two reads', async () => {
    const t = setup();
    await t.ask();
    await t.ask();
    t.reads[1]!.resolve([command('second')]);
    await tick();
    t.reads[0]!.resolve([command('first')]);
    await tick();
    assert.deepEqual(t.sent(), [['second']]);
  });

  it('keep the last list when the SDK fails or there is no folder', async () => {
    const t = setup();
    await t.ask();
    t.reads[0]!.resolve([command('a')]);
    await tick();
    await t.ask();
    t.reads[1]!.reject(new Error('no'));
    await tick();
    assert.deepEqual(t.sent(), [['a']]);
    const none = setup('Brak folderu.');
    await none.ask();
    assert.deepEqual(none.messages, []);
  });

  it('accepts the request without extra fields', () => {
    assert.deepEqual(parseWebviewMessage({ type: 'commands_request', x: 1 }), { type: 'commands_request' });
    assert.equal(parseWebviewMessage({ type: 'commands' }), undefined);
  });
});
