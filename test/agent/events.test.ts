import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assistant, delta, init, messageStart, setup, success, text, tick } from './fakeQuery';

test('creates one query lazily with the required options', async () => {
  const { queries, begin } = setup({ env: { ANTHROPIC_API_KEY: 'x', HOME: 'h' } });
  assert.equal(queries.length, 0);
  const first = await begin('/usage');
  first.query.emit(init(), success());
  await first.done;
  const second = await begin('two');
  second.query.emit(success());
  await second.done;

  assert.equal(queries.length, 1);
  assert.deepEqual(first.query.prompts.map((p) => p.message.content), ['/usage', 'two']);
  const { options } = first.query;
  assert.equal(options.cwd, 'C:/work');
  assert.equal(options.model, 'sonnet');
  assert.equal(options.permissionMode, 'default');
  assert.equal(options.includePartialMessages, true);
  assert.deepEqual(options.settingSources, ['user', 'project', 'local']);
  const { append, ...preset } = options.systemPrompt as { type: string; preset: string; append: string };
  assert.deepEqual(preset, { type: 'preset', preset: 'claude_code' });
  assert.match(append, /`relative\/path\.ext:line`/);
  assert.deepEqual(options.tools, { type: 'preset', preset: 'claude_code' });
  assert.deepEqual(options.env, { HOME: 'h' });
});

test('streamed text is emitted once and subagent text is left out', async () => {
  const { events, begin } = setup();
  const { done, query } = await begin();
  query.emit(
    init(),
    messageStart('m1'),
    delta('Hel'),
    delta('secret', 'task1'),
    delta('lo'),
    assistant('m1', [text('Hello')]),
    assistant('sub', [text('subagent')], { parent_tool_use_id: 'task1' }),
    success({ result: 'Hello' }),
  );
  await done;
  assert.deepEqual(events, [
    { type: 'text_delta', text: 'Hel' },
    { type: 'text_delta', text: 'lo' },
    { type: 'turn_end', reason: 'completed' },
  ]);
});

for (const [name, message] of [
  ['complete assistant message', assistant('u1', [text('Usage: 5%')])],
  ['local_command_output', { type: 'system', subtype: 'local_command_output', content: 'Usage: 5%' }],
  ['result only', undefined],
] as const) {
  test(`unstreamed command output arrives once: ${name}`, async () => {
    const { events, begin } = setup();
    const { done, query } = await begin('/usage');
    query.emit(init(), ...(message ? [message] : []), success({ result: 'Usage: 5%' }));
    await done;
    assert.deepEqual(events, [
      { type: 'text_delta', text: 'Usage: 5%' },
      { type: 'turn_end', reason: 'completed' },
    ]);
  });
}

test('tool use and result give tool_start and tool_end', async () => {
  const { events, begin } = setup();
  const { done, query } = await begin();
  const use = { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a' } };
  const result = { type: 'tool_result', tool_use_id: 't1', is_error: true };
  query.emit(
    assistant('m1', [use]),
    { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [result] } },
    success(),
  );
  await done;
  assert.deepEqual(events.slice(0, 2), [
    { type: 'tool_start', toolUseId: 't1', toolName: 'Read', input: { file_path: 'a' } },
    { type: 'tool_end', toolUseId: 't1', isError: true },
  ]);
});

test('conversation reset is forwarded', async () => {
  const { events, begin } = setup();
  const { done, query } = await begin('/clear');
  query.emit(init(), { type: 'conversation_reset' }, success());
  await done;
  assert.deepEqual(events, [{ type: 'conversation_reset' }, { type: 'turn_end', reason: 'completed' }]);
});

test('model change is reported once', async () => {
  const { events, begin, queries } = setup();
  const first = await begin();
  first.query.emit(init('claude-sonnet-x'), success());
  await first.done;
  const hook = queries[0]!.options.hooks!.PostModelSwitch![0]!.hooks[0]!;
  const switched = { hook_event_name: 'PostModelSwitch', source: 'command', to_model: 'claude-opus-x' };
  await hook(switched as unknown as Parameters<typeof hook>[0], undefined, {
    signal: new AbortController().signal,
  });
  const second = await begin();
  second.query.emit(init('claude-opus-x[1m]'), success());
  await second.done;
  await tick();
  assert.deepEqual(
    events.filter((e) => e.type === 'model_changed'),
    [{ type: 'model_changed', model: 'claude-opus-x' }],
  );
});

test('model change seen only in init is reported', async () => {
  const { events, begin } = setup();
  for (const model of ['claude-sonnet-x', 'claude-haiku-x', 'claude-haiku-x']) {
    const { done, query } = await begin();
    query.emit(init(model), success());
    await done;
  }
  assert.equal(events.filter((e) => e.type === 'model_changed').length, 1);
});

test('a background turn does not settle the pending send', async () => {
  const { events, begin } = setup();
  const { done, query } = await begin();
  query.emit(success({ origin: { kind: 'task-notification' } }));
  await tick();
  assert.equal(events.length, 0);
  query.emit(success());
  await done;
  assert.equal(events.length, 1);
});

test('the stale init that follows /model does not bring the old model back', async () => {
  const { events, begin } = setup();
  const models = () => events.flatMap((e) => (e.type === 'model_changed' ? [e.model] : []));

  // Real order: the hook fires first, then the init of the same turn still names the old model.
  const switchModel = async (from: string, to: string) => {
    const { done, query } = await begin(`/model ${to}`);
    const hook = query.options.hooks!.PostModelSwitch![0]!.hooks[0]!;
    const event = { hook_event_name: 'PostModelSwitch', source: 'command', from_model: from, to_model: to };
    await hook(event as unknown as Parameters<typeof hook>[0], undefined, { signal: new AbortController().signal });
    query.emit(init(from), success());
    await done;
  };

  await switchModel('claude-sonnet-x', 'claude-haiku-x');
  assert.deepEqual(models(), ['claude-haiku-x']);
  await switchModel('claude-haiku-x', 'claude-opus-x');
  assert.deepEqual(models(), ['claude-haiku-x', 'claude-opus-x']);

  const { done, query } = await begin('hi');
  query.emit(init('claude-opus-x'), success());
  await done;
  assert.deepEqual(models(), ['claude-haiku-x', 'claude-opus-x']);
});
