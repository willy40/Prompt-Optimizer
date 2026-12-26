import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentEvent } from '../../src/types';
import { assistant, delta, init, setup, success, text, tick } from './fakeQuery';

const interrupted: AgentEvent = { type: 'turn_end', reason: 'interrupted' };
const completed: AgentEvent = { type: 'turn_end', reason: 'completed' };

function onlyError(events: AgentEvent[]): string {
  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(event?.type, 'error');
  return event?.type === 'error' ? event.message : '';
}

test('a second send during a turn is rejected', async () => {
  const { session, begin } = setup();
  const { done, query } = await begin();
  await assert.rejects(session.send('again'), /jeszcze odpowiada/);
  query.emit(success());
  await done;
});

test('interrupt ends the turn as interrupted', async () => {
  const { session, events, begin } = setup();
  const { done, query } = await begin();
  query.emit(init());
  await tick();
  await session.interrupt();
  query.emit({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [] });
  await done;
  assert.equal(query.interrupts, 1);
  assert.deepEqual(events, [interrupted]);
});

test('interrupt before the CLI picked the prompt up closes the query', async () => {
  const { session, events, queries } = setup();
  const done = session.send('hi');
  await session.interrupt();
  await done;
  await tick();
  assert.equal(queries[0]?.closed, true);
  assert.equal(queries[0]?.interrupts, 0);
  assert.equal(queries[0]?.prompts.length, 0);
  assert.deepEqual(events, [interrupted]);
});

test('an authentication error gives one readable error', async () => {
  const { events, begin } = setup();
  const { done, query } = await begin();
  query.emit(
    assistant('e1', [text('Please run /login')], { error: 'authentication_failed' }),
    success({ is_error: true, result: 'Please run /login' }),
  );
  await done;
  assert.match(onlyError(events), /logowania.*Please run \/login/);
});

for (const [subtype, expected] of [
  ['error_max_turns', /maksymalną liczbę/],
  ['error_during_execution', /boom/],
] as const) {
  test(`${subtype} gives an error, and the exit after it adds none`, async () => {
    const { events, begin } = setup();
    const { done, query } = await begin();
    query.emit({ type: 'result', subtype, is_error: true, errors: ['boom'] });
    await done;
    query.die(new Error('exit code 1'));
    await tick();
    assert.match(onlyError(events), expected);
  });
}

test('process death gives an error and the next send resumes the session', async () => {
  const { events, begin, queries } = setup();
  const first = await begin();
  first.query.emit(init('claude-sonnet-x', 'abc'));
  first.query.die(new Error('crash'));
  await first.done;
  assert.match(onlyError(events), /crash/);

  const second = await begin();
  assert.equal(queries.length, 2);
  assert.equal(second.query.options.resume, 'abc');
  second.query.die();
  await second.done;

  // The resumed process never started, so the session is given up.
  const third = await begin();
  assert.equal(third.query.options.resume, undefined);
  third.query.emit(success());
  await third.done;
  assert.deepEqual(events.at(-1), completed);
});

test('reset settles the turn and ignores late messages', async () => {
  const { session, events, begin } = setup();
  const first = await begin();
  first.query.emit(init());
  await tick();
  await session.reset();
  await first.done;
  assert.equal(first.query.closed, true);
  first.query.emit(delta('late'), success());
  first.query.die(new Error('killed'));
  await tick();
  assert.deepEqual(events, [interrupted]);

  const second = await begin();
  assert.notEqual(second.query, first.query);
  assert.equal(second.query.options.resume, undefined);
  second.query.emit(success());
  await second.done;
  assert.deepEqual(events, [interrupted, completed]);
});

test('dispose settles the turn and refuses further sends', async () => {
  const { session, begin } = setup();
  const { done, query } = await begin();
  session.dispose();
  await done;
  assert.equal(query.closed, true);
  await assert.rejects(session.send('x'), /zamknięta/);
});

test('setModel only stores the model before the first send, later calls the query', async () => {
  const { session, events, queries, begin } = setup();
  await session.setModel('opus');
  assert.equal(queries.length, 0);
  const { done, query } = await begin();
  assert.equal(query.options.model, 'opus');
  query.emit(init('claude-opus-x'), success());
  await done;
  await session.setModel('haiku');
  assert.deepEqual(query.models, ['haiku']);
  const next = await begin();
  next.query.emit(init('claude-haiku-x'), success());
  await next.done;
  assert.equal(events.filter((e) => e.type === 'model_changed').length, 0);
});

test('a failing start is an error event, not a rejection', async () => {
  const { session, events } = setup({
    query: () => {
      throw new Error('no binary');
    },
  });
  await session.send('hi');
  assert.match(onlyError(events), /no binary/);
});
