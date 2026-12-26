import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init, setup, success, tick } from './fakeQuery';

const usage = (input: number, output: number, read: number | null, creation: number | null) => ({
  input_tokens: input,
  output_tokens: output,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: creation,
});
const result = (cost: number, extra: object = {}) =>
  success({ total_cost_usd: cost, usage: usage(1, 2, 3, 4), ...extra });
const totals = (costUsd: number, turns: number) => ({
  costUsd,
  inputTokens: turns,
  outputTokens: 2 * turns,
  cacheReadTokens: 3 * turns,
  cacheCreationTokens: 4 * turns,
});

async function turn(t: ReturnType<typeof setup>, ...messages: object[]) {
  const { done, query } = await t.begin();
  query.emit(...messages);
  await done;
}

/** Kills the process, so that the next turn resumes the session on a new query. */
async function crash(t: ReturnType<typeof setup>) {
  t.queries.at(-1)!.die();
  await tick();
}

test('getMetrics starts at zero, returns a copy and does not start Claude', () => {
  const t = setup();
  const metrics = t.session.getMetrics();
  assert.deepEqual(metrics, totals(0, 0));
  metrics.costUsd = 5;
  assert.equal(t.session.getMetrics().costUsd, 0);
  assert.equal(t.queries.length, 0);
});

test('tokens are summed over turns and the cost is the latest running total', async () => {
  const t = setup();
  await turn(t, init(), result(0.25));
  await turn(t, result(0.75, { usage: usage(1, 2, 3, 4) }));
  assert.deepEqual(t.session.getMetrics(), totals(0.75, 2));
  await turn(t, success({ total_cost_usd: 1, usage: usage(10, 20, null, null) }));
  await turn(t, success());
  assert.deepEqual(t.session.getMetrics(), {
    costUsd: 1,
    inputTokens: 12,
    outputTokens: 24,
    cacheReadTokens: 6,
    cacheCreationTokens: 8,
  });
});

for (const [name, first, second, expected] of [
  ['continues the saved total', 0.75, 1, [0.75, 1]],
  ['starts from zero', 0.25, 0.5, [0.75, 1]],
] as const) {
  test(`cost after a resume that ${name}`, async () => {
    const t = setup();
    await turn(t, init(), result(0.5));
    await crash(t);
    await turn(t, init(), result(first));
    assert.equal(t.queries[1]!.options.resume, 's1');
    assert.equal(t.session.getMetrics().costUsd, expected[0]);
    await turn(t, result(second));
    assert.deepEqual(t.session.getMetrics(), totals(expected[1], 3));
  });
}

test('a query that could not resume adds to the earlier cost', async () => {
  const t = setup();
  await turn(t, init(), result(0.5));
  await crash(t);
  // The resumed process dies before init, so the session id is dropped.
  const failed = await t.begin();
  failed.query.die();
  await failed.done;
  await turn(t, init(), result(0.75));
  assert.equal(t.queries[2]!.options.resume, undefined);
  assert.equal(t.session.getMetrics().costUsd, 1.25);
});

test('zeroed results do not lower the cost', async () => {
  const t = setup();
  await turn(t, init(), result(0.5));
  await turn(t, { type: 'result', subtype: 'error_during_execution', is_error: true, total_cost_usd: 0, errors: [] });
  assert.equal(t.session.getMetrics().costUsd, 0.5);
  await crash(t);
  await turn(t, init(), result(0));
  await turn(t, result(0.25));
  assert.equal(t.session.getMetrics().costUsd, 0.75);
});

test('interrupted, failed, background and unexpected results count', async () => {
  const t = setup();
  const { done, query } = await t.begin();
  query.emit(init());
  await tick();
  await t.session.interrupt();
  query.emit(result(0.25));
  await done;
  await turn(t, result(0.5, { is_error: true }));
  const next = await t.begin();
  next.query.emit(result(0.75, { origin: { kind: 'task-notification' } }), result(1));
  await next.done;
  next.query.emit(result(1.25, { origin: { kind: 'task-notification' } }));
  await tick();
  assert.deepEqual(t.session.getMetrics(), totals(1.25, 5));
});

test('New Conversation resets the metrics', async () => {
  const t = setup();
  await turn(t, init(), result(0.5));
  await t.session.reset();
  assert.deepEqual(t.session.getMetrics(), totals(0, 0));
  await turn(t, init(), result(0.25));
  assert.deepEqual(t.session.getMetrics(), totals(0.25, 1));
});

test('/clear resets the metrics, also a base fixed before it', async () => {
  const t = setup();
  await turn(t, init(), result(0.5));
  await crash(t);
  await turn(t, init(), result(0.25));
  await turn(t, { type: 'conversation_reset' }, success({ total_cost_usd: 0, usage: usage(0, 0, 0, 0) }));
  assert.deepEqual(t.session.getMetrics(), totals(0, 0));
  await turn(t, init('claude-sonnet-x', 's2'), result(0.125));
  assert.deepEqual(t.session.getMetrics(), totals(0.125, 1));
});
