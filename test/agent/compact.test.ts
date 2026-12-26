import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assistant, init, setup, success, text } from './fakeQuery';

const boundary = (trigger: string) => ({
  type: 'system',
  subtype: 'compact_boundary',
  compact_metadata: { trigger, pre_tokens: 32327, post_tokens: 9497 },
});

test('/compact is reported, because the CLI returns nothing else', async () => {
  const { events, begin } = setup();
  const { done, query } = await begin('/compact');
  query.emit(init(), boundary('manual'), success({ result: '' }));
  await done;
  assert.deepEqual(events, [
    { type: 'text_delta', text: '\n\nSkompaktowano rozmowę (32327 → 9497 tokenów).\n\n' },
    { type: 'turn_end', reason: 'completed' },
  ]);
});

test('an automatic compaction is named as such', async () => {
  const { events, begin } = setup();
  const { done, query } = await begin();
  query.emit(init(), boundary('auto'), assistant('m1', [text('dalej')]), success());
  await done;
  assert.match((events[0] as { text: string }).text, /Automatycznie skompaktowano/);
});

test('a failed compaction says why', async () => {
  const { events, begin } = setup();
  const { done, query } = await begin('/compact');
  query.emit(
    { type: 'system', subtype: 'status', status: null, compact_result: 'failed', compact_error: 'za mało' },
    success({ result: '' }),
  );
  await done;
  assert.match((events[0] as { text: string }).text, /Nie udało się skompaktować rozmowy\. \(za mało\)/);
});
