import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PermissionDecision, PermissionRequest } from '../../src/types';
import { setup, success } from './fakeQuery';

const suggestions = [{ type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'session' }];

async function connect(answer: (request: PermissionRequest) => Promise<PermissionDecision>) {
  const requests: PermissionRequest[] = [];
  const context = setup({
    broker: {
      request: (request) => {
        requests.push(request);
        return answer(request);
      },
    },
  });
  const turn = await context.begin();
  return { ...context, ...turn, requests };
}

test('builds the request and maps allow', async () => {
  const { query, requests } = await connect(async () => 'allow');
  assert.deepEqual(await query.askPermission({ title: 'T', decisionReason: 'why', defaultToNo: true }), {
    behavior: 'allow',
  });
  await query.askPermission({ description: 'D', decisionReason: 'why' });
  const [first, second] = requests;
  assert.deepEqual({ ...first, id: '' }, {
    id: '',
    toolName: 'Bash',
    input: { command: 'ls' },
    title: 'T',
    description: 'why',
    canAlwaysAllow: false,
    defaultToNo: true,
  });
  assert.equal(second?.description, 'D');
  assert.notEqual(first?.id, second?.id);
});

test('allow_always returns the suggestions only when offered', async () => {
  const { query, requests } = await connect(async () => 'allow_always');
  assert.deepEqual(await query.askPermission({ suggestions }), {
    behavior: 'allow',
    updatedPermissions: suggestions,
  });
  assert.deepEqual(await query.askPermission({ suggestions, suppressAlwaysAllowRule: true }), {
    behavior: 'allow',
  });
  assert.deepEqual(await query.askPermission({ suggestions: [] }), { behavior: 'allow' });
  assert.deepEqual(requests.map((r) => r.canAlwaysAllow), [true, false, false]);
});

test('deny, broker error and aborted signal all deny with a message', async () => {
  const denied = await connect(async () => 'deny');
  const failed = await connect(async () => Promise.reject(new Error('view closed')));
  const hanging = await connect(() => new Promise(() => {}));
  const abort = new AbortController();
  const pending = hanging.query.askPermission({}, abort.signal);
  abort.abort();
  for (const result of [
    await denied.query.askPermission(),
    await failed.query.askPermission(),
    await pending,
    await hanging.query.askPermission({}, abort.signal),
  ]) {
    assert.equal(result?.behavior, 'deny');
    assert.ok(result?.behavior === 'deny' && result.message.length > 0);
  }
  assert.equal(hanging.requests.length, 1);
});

test('reset denies a pending permission request', async () => {
  const { session, query, done } = await connect(() => new Promise(() => {}));
  const pending = query.askPermission();
  await session.reset();
  await done;
  assert.equal((await pending)?.behavior, 'deny');
  query.emit(success());
});
