import { noFiles } from './noFiles';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ChatController } from '../../src/panel/controller';
import { historyMessages } from '../../src/panel/history';
import { composeAnswers } from '../../src/panel/questions';
import { parseWebviewMessage } from '../../src/panel/validate';
import { MAX_ANSWER_LENGTH } from '../../src/shared/questions';
import type {
  AgentEvent,
  AgentSession,
  HostMessage,
  PermissionBroker,
  PermissionReply,
  Question,
  QuestionAnswer,
  QuestionRecord,
} from '../../src/types';

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const option = (label: string) => ({ label, description: '' });
const questions: Question[] = [
  { question: 'One?', header: 'H', multiSelect: false, options: [option('Red, warm'), option('Go (Recommended)')] },
  { question: 'Many?', header: 'H', multiSelect: true, options: [option('A'), option('B')] },
];
const answer = (selected: string[], text?: string): QuestionAnswer => ({
  selected,
  other: text !== undefined,
  text: text ?? '',
});
const good = [answer(['Go (Recommended)']), answer(['B', 'A'], ' own, words ')];

describe('answers from the view', () => {
  it('composes labels and free text', () => {
    assert.deepEqual(composeAnswers(questions, good), ['Go (Recommended)', 'A, B, own, words']);
    assert.deepEqual(composeAnswers(questions, [answer([], 'free'), answer(['A'])]), ['free', 'A']);
    assert.deepEqual(composeAnswers(questions, [answer(['Red, warm']), answer([], 'x')]), ['Red, warm', 'x']);
  });

  it('ignores a kept text that is not chosen', () => {
    const kept = { selected: ['Red, warm'], other: false, text: 'typed before' };
    assert.deepEqual(composeAnswers(questions, [kept, answer(['A'])]), ['Red, warm', 'A']);
  });

  it('refuses hostile answers', () => {
    const fine = answer(['A']);
    const bad: QuestionAnswer[][] = [
      [],
      [answer(['Red, warm'])],
      [answer(['Red']), fine],
      [answer([]), fine],
      [answer(['Red, warm', 'Go (Recommended)']), fine],
      [answer(['Red, warm'], 'and more'), fine],
      [answer([], '  '), fine],
      [answer([], 'x'.repeat(MAX_ANSWER_LENGTH + 1)), fine],
      [answer(['Red, warm']), answer(['A', 'A'])],
      [answer(['Red, warm']), answer(['A', 'C'])],
      [answer(['Red, warm']), answer([])],
    ];
    for (const answers of bad) assert.equal(composeAnswers(questions, answers), undefined, JSON.stringify(answers));
  });

  it('checks the shape of the messages', () => {
    const message = { type: 'question_answer', id: 'q', answers: good };
    assert.deepEqual(parseWebviewMessage(message), message);
    assert.deepEqual(parseWebviewMessage({ type: 'question_skip', id: 'q', x: 1 }), { type: 'question_skip', id: 'q' });
    for (const answers of [
      'x',
      [null],
      [{ selected: 'A', other: false, text: '' }],
      [{ selected: [1], other: false, text: '' }],
      [{ selected: [], other: 1, text: '' }],
      [{ selected: [], other: true, text: 'x'.repeat(MAX_ANSWER_LENGTH + 1) }],
      Array(5).fill(answer([])),
    ]) {
      assert.equal(parseWebviewMessage({ type: 'question_answer', id: 'q', answers }), undefined);
      assert.equal(parseWebviewMessage({ type: 'question_draft', id: 'q', answers }), undefined);
    }
    assert.equal(parseWebviewMessage({ type: 'question_skip' }), undefined);
  });
});

async function setup() {
  let broker!: PermissionBroker;
  let listener: (event: AgentEvent) => void = () => {};
  const session = {
    send: () => new Promise<void>(() => {}),
    interrupt: async () => {},
    reset: async () => {},
    getUsage: async () => undefined,
    getCommands: async () => [],
    onEvent: (next: (event: AgentEvent) => void) => {
      listener = next;
      return () => {};
    },
    dispose: () => {},
  } as unknown as AgentSession;
  const controller = new ChatController({
    files: noFiles,
    optimizer: { optimize: async () => ({ kind: 'skipped', reason: 'short' }) },
    createSession: (permissionBroker) => {
      broker = permissionBroker;
      return session;
    },
    initialModel: 'sonnet',
    getAutoSend: () => false,
    getOptimizerEnabled: () => true,
    setOptimizerEnabled: async () => {},
    getEditorContext: () => undefined,
    getContextEnabled: () => true,
    setContextEnabled: async () => {},
  });
  let messages: HostMessage[] = [];
  const view = () => {
    messages = [];
    return controller.attach((message) => messages.push(message));
  };
  const detach = view();
  await controller.handle({ type: 'ready' });
  void controller.handle({ type: 'submit', text: 'hi' });
  await tick();
  const ask = (signal = new AbortController().signal) => {
    const out: { reply?: PermissionReply } = {};
    void broker
      .request(
        { id: 'q', toolName: 'AskUserQuestion', input: {}, canAlwaysAllow: false, defaultToNo: false, questions },
        signal,
      )
      .then((reply) => (out.reply = reply));
    return out;
  };
  const of = <T extends HostMessage['type']>(type: T) =>
    messages.filter((m): m is Extract<HostMessage, { type: T }> => m.type === type);
  return { controller, ask, of, view, detach, emit: (event: AgentEvent) => listener(event) };
}

describe('question card in the host', () => {
  it('takes only a valid answer for the pending question', async () => {
    const t = await setup();
    const out = t.ask();
    await t.controller.handle({ type: 'question_answer', id: 'other', answers: good });
    await t.controller.handle({ type: 'question_answer', id: 'q', answers: [answer(['nope']), answer(['A'])] });
    await t.controller.handle({ type: 'permission_decision', id: 'q', decision: 'allow' });
    await tick();
    assert.equal(out.reply, undefined);
    await t.controller.handle({ type: 'question_answer', id: 'q', answers: good });
    await tick();
    assert.deepEqual(out.reply, { answers: ['Go (Recommended)', 'A, B, own, words'] });
    assert.deepEqual(t.of('permission_closed'), [{ type: 'permission_closed', id: 'q' }]);
  });

  it('skips', async () => {
    const t = await setup();
    const out = t.ask();
    await t.controller.handle({ type: 'question_skip', id: 'q' });
    await tick();
    assert.equal(out.reply, 'skip');
  });

  it('restores the card with the choices in a new view', async () => {
    const t = await setup();
    const out = t.ask();
    const draft = [answer(['Red, warm']), answer(['A'], 'half typ')];
    await t.controller.handle({ type: 'question_draft', id: 'q', answers: draft });
    // The new view attaches before the old one goes, as when the chat moves to its window.
    t.view();
    t.detach();
    await t.controller.handle({ type: 'ready' });
    const [restored] = t.of('permission_request');
    assert.deepEqual(restored?.draft, draft);
    assert.equal(restored?.request.questions, questions);
    assert.equal(out.reply, undefined);
  });

  it('ends with Stop, New Conversation, abort and the last view', async () => {
    for (const end of ['stop', 'new', 'abort', 'close'] as const) {
      const t = await setup();
      const abort = new AbortController();
      const out = t.ask(abort.signal);
      if (end === 'stop') await t.controller.handle({ type: 'stop' });
      else if (end === 'new') await t.controller.handle({ type: 'new_conversation' });
      else if (end === 'abort') abort.abort();
      else t.detach();
      await tick();
      assert.equal(out.reply, 'deny', end);
    }
  });

  it('keeps the record in the log for a new view', async () => {
    const t = await setup();
    const record: QuestionRecord = { status: 'skipped', items: [{ header: 'H', question: 'One?' }] };
    t.emit({ type: 'question', toolUseId: 'q1', record });
    t.view();
    await t.controller.handle({ type: 'ready' });
    assert.ok(t.of('agent_event').some((m) => m.event.type === 'question' && m.event.record === record));
  });

  it('puts the record of a stored conversation into the log', () => {
    const record: QuestionRecord = { status: 'answered', items: [{ header: 'H', question: 'Q?', answer: 'A' }] };
    assert.deepEqual(
      historyMessages([
        { type: 'text', text: 'before' },
        { type: 'question', toolUseId: 'q1', record },
        { type: 'text', text: 'after' },
      ]).map((m) => (m.type === 'agent_event' ? m.event.type : m.type)),
      ['text_delta', 'question', 'text_delta', 'turn_end'],
    );
  });
});
