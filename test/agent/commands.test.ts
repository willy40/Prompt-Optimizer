import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { init, setup, success, tick } from './fakeQuery';

const raw = [
  { name: 'compact', description: 'd', argumentHint: '<x>', builtin: true },
  { name: 'exit', description: 'e', argumentHint: '', aliases: ['quit'] },
];
const compact = { name: 'compact', description: 'd', argumentHint: '<x>' };
const exit = { name: 'exit', description: 'e', argumentHint: '', aliases: ['quit'] };

describe('slash commands', () => {
  it('are read on the connection of the chat, without a prompt', async () => {
    const t = setup();
    await t.session.getUsage();
    t.queries[0]!.commands = raw;
    assert.deepEqual(await t.session.getCommands(), [compact, exit]);
    assert.equal(t.queries.length, 1);
    assert.deepEqual(t.queries[0]!.prompts, []);
  });

  it('are read from a new connection after a reset', async () => {
    const t = setup();
    await t.session.getCommands();
    await t.session.reset();
    await t.session.getCommands();
    assert.equal(t.queries.length, 2);
  });

  it('reject when the list cannot be read', async () => {
    const t = setup();
    await t.session.getCommands();
    t.queries[0]!.commandsFailure = new Error('no');
    await assert.rejects(t.session.getCommands());
  });

  it('pass on a pushed list', async () => {
    const t = setup();
    const { query } = await t.begin();
    query.emit({ type: 'system', subtype: 'commands_changed', commands: [raw[0]] });
    await tick();
    assert.deepEqual(t.events, [{ type: 'commands_changed', commands: [compact] }]);
  });

  it('leave out the terminal commands named by init, once, also after a restart', async () => {
    const t = setup();
    const { done, query } = await t.begin();
    query.commands = raw;
    query.emit({ ...init(), terminal_slash_commands: ['exit'] }, { ...init(), terminal_slash_commands: ['exit'] }, success());
    await done;
    await tick();
    assert.deepEqual(
      t.events.filter((event) => event.type === 'commands_changed'),
      [{ type: 'commands_changed', commands: [compact] }],
    );
    await t.session.reset();
    await t.session.getCommands();
    t.queries[1]!.commands = raw;
    assert.deepEqual(await t.session.getCommands(), [compact]);
  });
});
