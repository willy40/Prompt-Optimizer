import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentEvent, PermissionBroker } from '../../src/types';
import { init, setup, success, tick } from './fakeQuery';

const status = (permissionMode: string) => ({ type: 'system', subtype: 'status', status: null, permissionMode });
const initIn = (permissionMode: string) => ({ ...init(), permissionMode });
const changes = (events: AgentEvent[]) =>
  events.flatMap((event) => (event.type === 'permission_mode_changed' ? [event.mode] : []));

test('a mode picked before the start is passed to the query', async () => {
  const { session, queries, begin } = setup();
  assert.equal(await session.setPermissionMode('plan'), 'plan');
  assert.equal(queries.length, 0);
  const { done, query } = await begin();
  assert.equal(query.options.permissionMode, 'plan');
  query.emit(success());
  await done;
});

test('a live change records the mode in effect, not the one asked for', async () => {
  const { session, events, begin } = setup();
  const { done, query } = await begin();
  assert.equal(await session.setPermissionMode('acceptEdits'), 'acceptEdits');
  query.answerMode = async () => ({ mode: 'default' });
  assert.equal(await session.setPermissionMode('auto'), 'default');
  query.answerMode = async () => undefined;
  assert.equal(await session.setPermissionMode('plan'), 'plan');
  assert.deepEqual(query.modes, ['acceptEdits', 'auto', 'plan']);
  // Claude confirming the change is not news.
  query.emit(status('plan'), success());
  await done;
  assert.deepEqual(changes(events), []);
});

test('a refused mode rejects and keeps the old one', async () => {
  const { session, begin } = setup();
  const first = await begin();
  await session.setPermissionMode('plan');
  first.query.answerMode = async () => {
    throw new Error('not available');
  };
  await assert.rejects(session.setPermissionMode('auto'), /not available/);
  first.query.die();
  await first.done;
  const second = await begin();
  assert.equal(second.query.options.permissionMode, 'plan');
  second.query.emit(success());
  await second.done;
});

test('a change cut off by a closing connection is kept for the next one', async () => {
  const { session, begin } = setup();
  const first = await begin();
  let fail!: (error: Error) => void;
  first.query.answerMode = () => new Promise((_, reject) => (fail = reject));
  const pending = session.setPermissionMode('plan');
  await session.reset();
  fail(new Error('Query closed'));
  assert.equal(await pending, 'plan');
  await first.done;
  const second = await begin();
  assert.equal(second.query.options.permissionMode, 'plan');
  second.query.emit(success());
  await second.done;
});

test('changes made by Claude are reported, and a new conversation drops them', async () => {
  const { session, events, begin } = setup();
  await session.setPermissionMode('plan');
  const first = await begin();
  first.query.emit(initIn('plan'), status('acceptEdits'), status('acceptEdits'), success());
  await first.done;
  assert.deepEqual(changes(events), ['acceptEdits']);
  await session.reset();
  const second = await begin();
  assert.equal(second.query.options.permissionMode, 'plan');
  second.query.emit(success());
  await second.done;
});

test('the stale init of a turn does not revert a newer mode', async () => {
  const { session, events, begin } = setup();
  const { done, query } = await begin();
  await session.setPermissionMode('plan');
  query.emit(initIn('default'), status('plan'), success());
  await done;
  await tick();
  assert.deepEqual(changes(events), []);
  // Later turns are trusted again.
  const next = await begin();
  next.query.emit(initIn('acceptEdits'), success());
  await next.done;
  assert.deepEqual(changes(events), ['acceptEdits']);
});

test('a mode that is not offered is put back to asking', async () => {
  const { session, events, begin } = setup();
  await session.setPermissionMode('plan');
  const { done, query } = await begin();
  query.emit(status('bypassPermissions'), success());
  await done;
  assert.deepEqual(query.modes, ['default']);
  assert.deepEqual(changes(events), ['default']);
});

test('the passing model switch of plan mode does not change the selected model', async () => {
  const { session, events, begin } = setup({ model: 'haiku' });
  const first = await begin();
  first.query.emit(init('claude-haiku-x'), success());
  await first.done;
  await session.setPermissionMode('plan');
  const hook = first.query.options.hooks!.PostModelSwitch![0]!.hooks[0]!;
  const event = { hook_event_name: 'PostModelSwitch', source: 'auto', to_model: 'claude-sonnet-x' };
  await hook(event as unknown as Parameters<typeof hook>[0], undefined, { signal: new AbortController().signal });
  const second = await begin();
  second.query.emit(init('claude-haiku-x'), success());
  await second.done;
  assert.equal(events.filter((e) => e.type === 'model_changed').length, 0);
  await session.reset();
  const third = await begin();
  assert.equal(third.query.options.model, 'haiku');
  third.query.emit(success());
  await third.done;
});

test('keeping on planning is told to Claude', async () => {
  const broker: PermissionBroker = { request: async () => 'deny' };
  const { begin } = setup({ broker });
  const { done, query } = await begin();
  const result = await query.options.canUseTool!('ExitPlanMode', { plan: 'x' }, {
    signal: new AbortController().signal,
    toolUseID: 't1',
    requestId: 'r1',
  });
  assert.match(result?.behavior === 'deny' ? result.message : '', /dalej planować/);
  query.emit(success());
  await done;
});
