import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { getSessionMessages, listSessions, Options, query as sdkQuery, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { historyTokens, toConversationInfo, toHistory } from '../../src/agent/history';
import type { AgentSessionDeps } from '../../src/agent';
import { FakeQuery, init, setup, success, tick } from './fakeQuery';

const usage = (input: number, output: number) => ({
  input_tokens: input,
  output_tokens: output,
  cache_read_input_tokens: 10,
  cache_creation_input_tokens: null,
});
const entry = (type: 'user' | 'assistant', message: object, extra: object = {}) => ({
  type,
  uuid: 'u',
  session_id: 'old',
  parent_tool_use_id: null,
  parent_agent_id: null,
  message,
  ...extra,
});
const user = (content: unknown, extra: object = {}) => entry('user', { role: 'user', content }, extra);
const said = (id: string, content: object[], extra: object = {}, tokens = usage(1, 2)) =>
  entry('assistant', { id, model: 'claude-x', content, usage: tokens }, extra);
const text = (value: string) => ({ type: 'text', text: value });
const tool = (id: string) => ({ type: 'tool_use', id, name: 'Read', input: { file_path: 'a.c' } });
const result = (id: string, isError?: boolean) => ({ type: 'tool_result', tool_use_id: id, is_error: isError });
const history = (...messages: object[]) => toHistory(messages as never);

describe('stored conversation', () => {
  it('keeps text, tool calls and their results', () => {
    assert.deepEqual(
      history(
        user('pytanie'),
        said('m1', [{ type: 'thinking', thinking: 'hm' }]),
        said('m1', [tool('t1')]),
        said('m1', [tool('t2')]),
        said('m1', [tool('t3')]),
        user([result('t1'), result('t2', true)]),
        said('m2', [text('odpowiedź')]),
        user('[Request interrupted by user]'),
        user([{ type: 'image' }, text('co to?')]),
      ),
      [
        { type: 'user', text: 'pytanie' },
        { type: 'tool', toolUseId: 't1', toolName: 'Read', input: { file_path: 'a.c' }, isError: false },
        { type: 'tool', toolUseId: 't2', toolName: 'Read', input: { file_path: 'a.c' }, isError: true },
        { type: 'tool', toolUseId: 't3', toolName: 'Read', input: { file_path: 'a.c' } },
        { type: 'text', text: 'odpowiedź' },
        { type: 'interrupted' },
        { type: 'user', text: '[obraz]\nco to?' },
      ],
    );
  });

  it('skips what the user did not write', () => {
    const skipped = [
      user('meta', { is_meta: true }),
      user('summary', { isCompactSummary: true, is_meta: true }),
      user('task', { origin: { kind: 'task-notification' } }),
      user('<system-reminder>\nbe brief\n</system-reminder>'),
      user('<local-command-stdout>out</local-command-stdout>'),
      user('<local-command-caveat>c</local-command-caveat>'),
      user('<task-notification>x</task-notification>'),
      user('<bash-stdout>x</bash-stdout><bash-stderr></bash-stderr>'),
      user('sub prompt', { parent_tool_use_id: 't1' }),
      said('s1', [text('subagent')], { parent_tool_use_id: 't1' }),
      said('s2', [text('nested')], { parent_agent_id: 'agent' }),
      entry('assistant', { id: 'x', model: '<synthetic>', content: [text('No response requested.')] }),
    ];
    assert.deepEqual(history(...skipped), []);
  });

  it('shows commands plainly and drops reminders and foreign IDE blocks', () => {
    assert.deepEqual(
      history(
        user('<command-name>/context</command-name>\n  <command-message>context</command-message>\n  <command-args></command-args>', {
          isCompletedLocalCommand: true,
        }),
        user('<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>src</command-args>'),
        user('<bash-input>ls</bash-input>'),
        user([text('<ide_opened_file>a.c</ide_opened_file>'), text('hej<system-reminder>x</system-reminder>')]),
        user('tak', { origin: { kind: 'human' } }),
      ).map((item) => (item.type === 'user' ? item.text : item)),
      ['/context', '/review src', '! ls', 'hej', 'tak'],
    );
  });

  it('counts each main-loop API message once', () => {
    const tokens = historyTokens([
      said('m1', [text('a')], {}, usage(1, 1)),
      said('m1', [tool('t')], {}, usage(2, 90)),
      said('m2', [text('b')], {}, usage(3, 4)),
      said('s', [text('c')], { parent_tool_use_id: 't' }, usage(100, 100)),
    ] as never);
    assert.deepEqual(tokens, { inputTokens: 5, outputTokens: 94, cacheReadTokens: 20, cacheCreationTokens: 0 });
  });

  it('takes the title without the appended editor context', () => {
    const info = toConversationInfo(
      {
        sessionId: 'a',
        summary: 'napraw to <ide_opened_file>The user has',
        firstPrompt: 'napraw to\n\n<ide_selection>The user',
        lastModified: 5,
        gitBranch: 'main',
      },
      true,
    );
    assert.deepEqual(info, {
      id: 'a',
      title: 'napraw to',
      firstPrompt: 'napraw to',
      updatedAt: 5,
      gitBranch: 'main',
      current: true,
    });
  });
});

const stored = [user('hi'), said('m1', [text('hello')], {}, usage(100, 200))];

function agent(extra: Partial<AgentSessionDeps> = {}, messages: object[] = stored) {
  const reads: unknown[][] = [];
  const t = setup({
    listSessions: (async (options: unknown) => {
      reads.push(['list', options]);
      return [
        { sessionId: 'older', summary: 'b', lastModified: 1 },
        { sessionId: 'gone', summary: 'c', lastModified: 3, archived: true },
        { sessionId: 'old', summary: 'a', lastModified: 2, archived: false },
      ];
    }) as unknown as typeof listSessions,
    getSessionMessages: (async (...call: unknown[]) => {
      reads.push(['messages', ...call]);
      return messages;
    }) as unknown as typeof getSessionMessages,
    ...extra,
  });
  return { ...t, reads };
}
const cost = (total: number) => ({ session: { total_cost_usd: total } });

/** Resumes `old` and lets the connection be made. */
async function resume(t: ReturnType<typeof agent>) {
  (await t.session.loadConversation('old')).resume();
  await tick();
}

describe('resume', () => {
  it('lists the folder only, newest first, without archived ones and without starting Claude', async () => {
    const t = agent();
    assert.deepEqual((await t.session.listConversations()).map((item) => item.id), ['old', 'older']);
    assert.deepEqual(t.reads[0]![1], { dir: 'C:/work', limit: 200, includeWorktrees: false, includeProgrammatic: true });
    assert.equal(t.queries.length, 0);
  });

  it('loading changes nothing, resuming makes the next send continue that conversation', async () => {
    const t = agent();
    const loaded = await t.session.loadConversation('old');
    assert.equal(t.queries.length, 0);
    assert.deepEqual(t.session.getMetrics().inputTokens, 0);
    loaded.resume();
    const { done, query } = await t.begin('next');
    assert.equal(query.options.resume, 'old');
    assert.equal(query.options.permissionMode, 'default');
    assert.equal(query.prompts.length, 1);
    query.emit(init('claude-sonnet-x', 'old'), success());
    await done;
    assert.equal((await t.session.listConversations()).find((item) => item.current)?.id, 'old');
  });

  it('resumes with the mode the user picked, not the one Claude switched to', async () => {
    const t = agent();
    const first = await t.begin();
    first.query.emit(init(), { type: 'system', subtype: 'status', permissionMode: 'acceptEdits' }, success());
    await first.done;
    await resume(t);
    assert.equal(t.queries.at(-1)!.options.permissionMode, 'default');
    assert.equal(first.query.closed, true);
  });

  it('rejects a conversation without a transcript and keeps the current one', async () => {
    const t = agent({}, []);
    await assert.rejects(t.session.loadConversation('old'), /Nie znaleziono zapisu/);
    const { query } = await t.begin();
    assert.equal(query.options.resume, undefined);
  });

  it('refuses to resume while a turn is running', async () => {
    const t = agent();
    const loaded = await t.session.loadConversation('old');
    const { done, query } = await t.begin();
    assert.throws(() => loaded.resume(), /jeszcze odpowiada/);
    query.emit(success());
    await done;
  });

  it('starts fresh after reset', async () => {
    const t = agent();
    await resume(t);
    await t.session.reset();
    const { query } = await t.begin();
    assert.equal(query.options.resume, undefined);
    assert.deepEqual(t.session.getMetrics(), {
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
    });
  });
});

const tokens = { inputTokens: 100, outputTokens: 200, cacheReadTokens: 10, cacheCreationTokens: 0 };

/** Resumes `old` on a fake query that knows `saved` as the cost so far. */
async function resumedWithCost(saved: number | undefined, messages: object[] = stored) {
  const queries: FakeQuery[] = [];
  const query = ({ prompt, options }: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => {
    const created = new FakeQuery(prompt, options);
    if (saved !== undefined) created.usage = cost(saved);
    queries.push(created);
    return created;
  };
  const t = { ...agent({ query: query as unknown as typeof sdkQuery }, messages), queries };
  t.begin = async (prompt = 'hi') => {
    const done = t.session.send(prompt);
    await tick();
    return { done, query: queries.at(-1)! };
  };
  await resume(t);
  return t;
}

describe('metrics after resume', () => {
  const turn = async (t: ReturnType<typeof agent>, total: number) => {
    const { done, query } = await t.begin();
    query.emit(init('claude-sonnet-x', 'old'), success({ total_cost_usd: total, usage: usage(1, 1) }));
    await done;
  };

  it('has the tokens and the saved cost before the first answer, then the running total', async () => {
    const t = await resumedWithCost(0.5);
    assert.deepEqual(t.session.getMetrics(), { costUsd: 0.5, ...tokens });
    await turn(t, 0.75);
    assert.deepEqual(t.session.getMetrics(), {
      costUsd: 0.75,
      inputTokens: 101,
      outputTokens: 201,
      cacheReadTokens: 20,
      cacheCreationTokens: 0,
    });
  });

  it('claims no cost while it is not known, then takes the first total', async () => {
    const t = await resumedWithCost(undefined);
    assert.equal(t.session.getMetrics().costUsd, undefined);
    await turn(t, 0.75);
    assert.equal(t.session.getMetrics().costUsd, 0.75);
  });

  it('never shows a partial sum when Claude Code has no earlier cost', async () => {
    const t = await resumedWithCost(0);
    await turn(t, 0.01);
    assert.equal(t.session.getMetrics().costUsd, undefined);
  });

  it('knows that a conversation without API calls cost nothing', async () => {
    const t = await resumedWithCost(undefined, [user('/context')]);
    assert.equal(t.session.getMetrics().costUsd, 0);
  });
});

const notFound = {
  type: 'result',
  subtype: 'error_during_execution',
  is_error: true,
  errors: ['No conversation found with session ID: old'],
  total_cost_usd: 0,
};

describe('resume of a deleted transcript', () => {
  it('fails the running turn once; the next message starts a new conversation', async () => {
    const t = agent();
    await resume(t);
    const first = await t.begin();
    first.query.emit(notFound);
    first.query.die(new Error('exit 1'));
    await first.done;
    assert.match(JSON.stringify(t.events), /jej zapis już nie istnieje/);
    assert.equal(t.events.filter((event) => event.type === 'error').length, 1);
    const next = await t.begin();
    assert.equal(next.query.options.resume, undefined);
  });

  it('reports a failure that happened while idle on the next message', async () => {
    const t = agent();
    await resume(t);
    const idle = t.queries.at(-1)!;
    idle.emit(notFound);
    idle.die(new Error('exit 1'));
    await tick();
    assert.deepEqual(t.events, []);
    await t.session.send('hi');
    assert.match(JSON.stringify(t.events), /jej zapis już nie istnieje/);
    assert.equal(t.session.getMetrics().costUsd, 0);
    const next = await t.begin();
    assert.equal(next.query.options.resume, undefined);
  });

  it('tries again after an idle process death that proves nothing', async () => {
    const t = agent();
    await resume(t);
    t.queries.at(-1)!.die();
    await tick();
    assert.deepEqual(t.events, []);
    const { query } = await t.begin();
    assert.equal(query.options.resume, 'old');
  });
});

it('reports the id of the conversation with each init', async () => {
  const ids: string[] = [];
  const t = setup({ onSessionId: (id) => ids.push(id) });
  void t.session.send('a');
  await tick();
  t.queries[0]!.emit(init('claude-sonnet-x', 'abc'), success());
  await tick();
  assert.deepEqual(ids, ['abc']);
});
