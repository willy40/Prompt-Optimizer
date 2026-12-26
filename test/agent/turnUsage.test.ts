import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AgentEvent } from '../../src/types';
import { init, setup, success, tick } from './fakeQuery';

const usage = (input: number, output: number, read = 0, creation = 0) => ({
  input_tokens: input,
  output_tokens: output,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: creation,
});
const model = (input: number, output: number, read = 0, creation = 0) => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadInputTokens: read,
  cacheCreationInputTokens: creation,
});
const result = (cost: number, extra: object = {}) =>
  success({ total_cost_usd: cost, usage: usage(1, 2, 3, 4), ...extra });
const main = { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheCreationTokens: 4 };

async function turn(t: ReturnType<typeof setup>, ...messages: object[]) {
  const { done, query } = await t.begin();
  query.emit(...messages);
  await done;
  const end = t.events.at(-1) as Extract<AgentEvent, { type: 'turn_end' | 'error' }>;
  return end.usage;
}

describe('usage of one turn', () => {
  it('is its own tokens and the increase of the cost', async () => {
    const t = setup();
    assert.deepEqual(await turn(t, init(), result(0.25)), { ...main, costUsd: 0.25 });
    assert.deepEqual(await turn(t, result(0.75)), { ...main, costUsd: 0.5 });
    assert.equal(t.session.getMetrics().inputTokens, 2);
  });

  it('adds what modelUsage holds beyond the main conversation', async () => {
    const t = setup();
    const first = await turn(t, init(), result(1, { modelUsage: { a: model(1, 2, 3, 4), b: model(100, 20) } }));
    assert.equal(first?.otherTokens, 120);
    const second = await turn(t, result(2, { modelUsage: { a: model(2, 4, 6, 8), b: model(100, 20) } }));
    assert.equal(second?.otherTokens, undefined);
    const third = await turn(t, result(3, { modelUsage: { a: model(3, 6, 9, 12), b: model(105, 20) } }));
    assert.equal(third?.otherTokens, 5);
  });

  it('leaves it out while the earlier total is unknown, as after a restart', async () => {
    const t = setup();
    await turn(t, init(), result(1));
    t.queries[0]!.die();
    await tick();
    const resumed = await turn(t, init(), result(2, { modelUsage: { a: model(1000, 0) } }));
    assert.equal(resumed?.otherTokens, undefined);
    const next = await turn(t, result(3, { modelUsage: { a: model(1020, 0) } }));
    assert.equal(next?.otherTokens, 10);
  });

  it('leaves the cost out after a resume whose earlier cost is not known', async () => {
    const t = setup({
      getSessionMessages: (async () => [
        { type: 'assistant', uuid: 'u', session_id: 's', parent_tool_use_id: null, message: { id: 'm', content: [], usage: usage(5, 5) } },
      ]) as never,
    });
    (await t.session.loadConversation('s')).resume();
    await tick();
    const first = await turn(t, init(), result(4, { modelUsage: { a: model(500, 0) } }));
    assert.deepEqual(first, main);
    assert.deepEqual(await turn(t, result(4.5)), { ...main, costUsd: 0.5 });
  });

  it('starts over after /clear', async () => {
    const t = setup();
    await turn(t, init(), result(5, { modelUsage: { a: model(500, 0) } }));
    const cleared = await turn(
      t,
      { type: 'conversation_reset' },
      result(1, { modelUsage: { a: model(30, 0) } }),
    );
    assert.deepEqual(cleared, { ...main, costUsd: 1, otherTokens: 20 });
  });

  it('is carried by interrupted and failed turns', async () => {
    const t = setup();
    const { done, query } = await t.begin();
    query.emit(init());
    await tick();
    await t.session.interrupt();
    query.emit(result(1, { subtype: 'error_during_execution', errors: [] }));
    await done;
    assert.deepEqual(t.events.at(-1), { type: 'turn_end', reason: 'interrupted', usage: { ...main, costUsd: 1 } });
    assert.deepEqual(await turn(t, result(2, { is_error: true })), { ...main, costUsd: 1 });
    assert.equal(t.events.at(-1)!.type, 'error');
  });

  it('is absent without tokens', async () => {
    const t = setup();
    const none = { total_cost_usd: 0, usage: usage(0, 0) };
    assert.equal(await turn(t, init(), success(none)), undefined);
    assert.deepEqual(t.events.at(-1), { type: 'turn_end', reason: 'completed' });
  });

  it('does not count a background result, nor add it to the next turn', async () => {
    const t = setup();
    await turn(t, init(), result(1, { modelUsage: { a: model(10, 0) } }));
    const events = t.events.length;
    t.queries[0]!.emit(result(3, { origin: { kind: 'task-notification' }, modelUsage: { a: model(900, 0) } }));
    await tick();
    assert.equal(t.events.length, events);
    assert.deepEqual(await turn(t, result(4, { modelUsage: { a: model(910, 0) } })), { ...main, costUsd: 1 });
  });
});
