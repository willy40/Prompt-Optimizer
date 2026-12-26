import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { toHistory } from '../../src/agent/history';
import { CANCELLED_QUESTION, parseQuestions, questionRecord, SKIPPED_QUESTION } from '../../src/agent/questions';
import type { PermissionReply, PermissionRequest, Question } from '../../src/types';
import { assistant, setup, success, tick } from './fakeQuery';

const option = (label: string) => ({ label, description: `about ${label}` });
const one = {
  question: 'Which one?',
  header: 'Pick',
  multiSelect: false,
  options: [option('Red, warm'), option('Blue (Recommended)')],
};
const many = { question: 'Which "ones"?', header: 'More', multiSelect: true, options: [option('A'), option('B')] };
const input = { questions: [one, many] };

async function connect(reply: (request: PermissionRequest) => Promise<PermissionReply>) {
  const requests: PermissionRequest[] = [];
  const context = setup({
    broker: {
      request: (request) => {
        requests.push(request);
        return reply(request);
      },
    },
  });
  const turn = await context.begin();
  const ask = (value: Record<string, unknown> = input, signal = new AbortController().signal) =>
    turn.query.options.canUseTool!('AskUserQuestion', value, { signal, toolUseID: 'q1', requestId: 'r1' });
  return { ...context, ...turn, requests, ask };
}

const use = (id: string, value: object = input) =>
  assistant('m1', [{ type: 'tool_use', id, name: 'AskUserQuestion', input: value }]);

const result = (id: string, content: string, extra: object = {}, structured?: unknown) => ({
  type: 'user',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...extra }] },
  ...(structured ? { tool_use_result: structured } : {}),
});

const written = 'The user answered: "Which one?"="Red, warm", "Which "ones"?"="A, B, say "hi", twice". Read on.';
const answered = [
  { header: 'Pick', question: 'Which one?', answer: 'Red, warm' },
  { header: 'More', question: 'Which "ones"?', answer: 'A, B, say "hi", twice' },
];

describe('input of AskUserQuestion', () => {
  it('keeps the labels as written and defaults multiSelect', () => {
    const { multiSelect: _, ...plain } = one;
    assert.deepEqual(parseQuestions({ questions: [plain] }), [one]);
    assert.equal(parseQuestions(input)![0]!.options[1]!.label, 'Blue (Recommended)');
    const preview = { ...one, options: [{ ...option('a'), preview: 'x\ny' }, option('b')] };
    assert.equal(parseQuestions({ questions: [preview] })![0]!.options[0]!.preview, 'x\ny');
  });

  it('refuses malformed input', () => {
    const bad: unknown[] = [
      undefined,
      {},
      { questions: 'x' },
      { questions: [] },
      { questions: [one, one] },
      { questions: [one, many, one, many, one] },
      { questions: [null] },
      { questions: [{ ...one, question: ' ' }] },
      { questions: [{ ...one, header: 1 }] },
      { questions: [{ ...one, multiSelect: 'yes' }] },
      { questions: [{ ...one, options: [option('a')] }] },
      { questions: [{ ...one, options: [option('a'), option('a')] }] },
      { questions: [{ ...one, options: [option('a'), { label: 'b' }] }] },
      { questions: [{ ...one, options: [option('a'), { ...option('b'), preview: 7 }] }] },
      { questions: [{ ...one, options: [option('a'), option('b'.repeat(2000))] }] },
    ];
    for (const value of bad) assert.equal(parseQuestions(value), undefined, JSON.stringify(value));
  });
});

describe('canUseTool for a question', () => {
  it('returns the answers keyed by the question text', async () => {
    const { ask, requests } = await connect(async () => ({ answers: ['Red, warm', 'A, B, own words'] }));
    assert.deepEqual(await ask(), {
      behavior: 'allow',
      updatedInput: {
        questions: input.questions,
        answers: { 'Which one?': 'Red, warm', 'Which "ones"?': 'A, B, own words' },
      },
    });
    assert.equal(requests[0]!.questions!.length, 2);
    assert.equal(requests[0]!.canAlwaysAllow, false);
  });

  it('tells Claude about a skipped and a cancelled question', async () => {
    const skipped = await connect(async () => 'skip');
    assert.deepEqual(await skipped.ask(), { behavior: 'deny', message: SKIPPED_QUESTION });
    const replies: PermissionReply[] = ['deny', 'allow', 'allow_always', { answers: ['only one'] }];
    for (const reply of replies) {
      const context = await connect(async () => reply);
      assert.deepEqual(await context.ask(), { behavior: 'deny', message: CANCELLED_QUESTION });
    }
  });

  it('denies on abort', async () => {
    const { ask } = await connect(() => new Promise(() => {}));
    const abort = new AbortController();
    const pending = ask(input, abort.signal);
    abort.abort();
    assert.equal((await pending)?.behavior, 'deny');
  });

  it('gives malformed input the generic card', async () => {
    const { ask, requests } = await connect(async () => 'allow');
    assert.deepEqual(await ask({ questions: 'x' }), { behavior: 'allow' });
    assert.equal(requests[0]!.questions, undefined);
  });
});

describe('question in the chat', () => {
  it('asks for previews', async () => {
    const { query } = await connect(async () => 'skip');
    assert.deepEqual(query.options.toolConfig, { askUserQuestion: { previewFormat: 'markdown' } });
  });

  it('replaces the tool row with a record of the answers', async () => {
    const { query, events, done } = await connect(async () => 'skip');
    const structured = { answers: { 'Which one?': 'Red, warm', 'Which "ones"?': 'A, B, say "hi", twice' } };
    query.emit(use('q1'), result('q1', 'other wording', {}, structured), success());
    await done;
    assert.deepEqual(events.slice(0, 1), [
      { type: 'question', toolUseId: 'q1', record: { status: 'answered', items: answered } },
    ]);
    assert.ok(!events.some((event) => event.type === 'tool_start' || event.type === 'tool_end'));
  });

  it('records a skipped and an interrupted question', async () => {
    const { session, query, events, done } = await connect(async () => 'skip');
    query.emit(use('q1'), result('q1', SKIPPED_QUESTION, { is_error: true }), use('q2'), use('q3'));
    query.emit(result('q2', 'Error', { is_error: true }));
    await tick();
    await tick();
    await session.reset();
    await done;
    const statuses = events.flatMap((event) => (event.type === 'question' ? [event.record.status] : []));
    // The reset drops the conversation, so q3 is not recorded.
    assert.deepEqual(statuses, ['skipped', 'unanswered']);
  });

  it('records a question without a result when the turn ends', async () => {
    const { query, events, done } = await connect(async () => 'skip');
    query.emit(use('q1'), success());
    await done;
    assert.deepEqual(events.map((event) => event.type), ['question', 'turn_end']);
  });

  it('keeps the tool row for malformed input', async () => {
    const { query, events, done } = await connect(async () => 'skip');
    query.emit(use('q1', { questions: [] }), result('q1', 'bad', { is_error: true }), success());
    await done;
    assert.deepEqual(events.map((event) => event.type), ['tool_start', 'tool_end', 'turn_end']);
  });
});

describe('question in a stored conversation', () => {
  const entry = (type: 'user' | 'assistant', message: object) => ({
    type,
    uuid: 'u',
    session_id: 's',
    parent_tool_use_id: null,
    parent_agent_id: null,
    message,
  });
  const stored = (content?: string, isError?: boolean) =>
    toHistory([
      entry('assistant', { content: [{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input }] }),
      ...(content === undefined
        ? []
        : [entry('user', { content: [{ type: 'tool_result', tool_use_id: 'q1', content, is_error: isError }] })]),
    ] as never);
  const record = (content?: string, isError?: boolean) => {
    const [item] = stored(content, isError);
    assert.ok(item?.type === 'question');
    return item.record;
  };

  it('reads the answers from the stored result', () => {
    assert.deepEqual(record(written), { status: 'answered', items: answered });
    // The wording of another CLI version.
    const older = 'Your questions have been answered: "Which one?"="Blue". You can now continue.';
    const [first, second] = record(older).items;
    assert.equal(first!.answer, 'Blue');
    assert.equal(second!.answer, undefined);
  });

  it('keeps the question when there is no readable answer', () => {
    assert.equal(record().status, 'unanswered');
    assert.equal(record(SKIPPED_QUESTION, true).status, 'skipped');
    assert.equal(record('interrupted', true).status, 'unanswered');
    assert.deepEqual(record('something else').items.map((item) => item.answer), [undefined, undefined]);
  });

  it('reads content blocks', () => {
    const questions = parseQuestions(input) as Question[];
    const content = [{ type: 'text', text: written }];
    assert.deepEqual(questionRecord(questions, { content, isError: false }).items, answered);
  });
});
