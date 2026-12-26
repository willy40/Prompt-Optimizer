import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init, setup, success } from './fakeQuery';

const limits = {
  rate_limits: { five_hour: { utilization: 11, resets_at: '2026-12-25T23:50:00Z' }, seven_day: { utilization: 2, resets_at: null } },
};

test('getUsage reads the plan limits and shares the connection with send', async () => {
  const { session, queries, events, begin } = setup();
  assert.equal(await session.getUsage(), undefined);
  queries[0]!.usage = limits;
  assert.deepEqual(await session.getUsage(), {
    session: { percent: 11, resetsAt: '2026-12-25T23:50:00Z' },
    week: { percent: 2 },
  });
  const { done, query } = await begin();
  query.emit(init(), success());
  await done;
  assert.equal(queries.length, 1);
  assert.deepEqual(events, [{ type: 'turn_end', reason: 'completed' }]);
});

test('getUsage and send started together open one connection', async () => {
  const { session, queries, begin } = setup();
  const usage = session.getUsage();
  const { done, query } = await begin();
  await usage;
  assert.equal(queries.length, 1);
  query.emit(init(), success());
  await done;
});

test('getUsage is undefined without plan limits, on failure and after dispose', async () => {
  const { session, queries } = setup();
  await session.getUsage();
  for (const usage of [{ rate_limits: null }, { rate_limits: { five_hour: { utilization: null } } }]) {
    queries[0]!.usage = usage;
    assert.equal(await session.getUsage(), undefined);
  }
  session.dispose();
  assert.equal(await session.getUsage(), undefined);
  assert.equal(queries.length, 1);

  const broken = setup({ query: () => { throw new Error('no binary'); } });
  assert.equal(await broken.session.getUsage(), undefined);
  assert.deepEqual(broken.events, []);
});
