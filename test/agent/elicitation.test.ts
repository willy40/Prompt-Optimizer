import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseSchema, toElicitation } from '../../src/agent/elicitation';
import type { Elicitation, ElicitationReply } from '../../src/types';
import { assistant, delta, init, messageStart, setup, success, text, tick } from './fakeQuery';

const request = (extra: object = {}) => ({ serverName: 'srv', message: 'Give', mode: 'form' as const, ...extra });
const schema = (properties: object, required: string[] = []) => ({ type: 'object', properties, required });

describe('schema of an MCP form', () => {
  it('reads every field type with its constraints', () => {
    const fields = parseSchema(
      schema(
        {
          s: { type: 'string', title: 'S', description: 'd', format: 'email', minLength: 1, maxLength: 9, pattern: '(a+)+$' },
          n: { type: 'number', minimum: 0, maximum: 5, default: 2.5 },
          i: { type: 'integer', default: 3 },
          b: { type: 'boolean', default: true },
          e: { type: 'string', enum: ['a', 'b'], enumNames: ['A', 'B'], default: 'b' },
          o: { type: 'string', oneOf: [{ const: 'x', title: 'X' }, { const: 'y' }] },
          m: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'string', enum: ['1', '2'] }, default: ['2'] },
          t: { type: 'array', items: { anyOf: [{ const: 'q', title: 'Q' }] } },
        },
        ['s'],
      ),
    )!;
    assert.deepEqual(fields[0], {
      name: 's', title: 'S', description: 'd', required: true,
      kind: 'string', format: 'email', minLength: 1, maxLength: 9,
    });
    assert.deepEqual(fields.map((f) => f.kind), ['string', 'number', 'integer', 'boolean', 'choice', 'choice', 'multi', 'multi']);
    assert.deepEqual(fields.map((f) => f.default), [undefined, 2.5, 3, true, 'b', undefined, ['2'], undefined]);
    assert.deepEqual(fields[4]!.options, [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]);
    assert.deepEqual(fields[5]!.options, [{ value: 'x', label: 'X' }, { value: 'y', label: 'y' }]);
    assert.deepEqual([fields[6]!.minItems, fields[6]!.maxItems], [1, 2]);
  });

  it('drops a default that the field would refuse', () => {
    const fields = parseSchema(
      schema({
        n: { type: 'number', default: '3' },
        i: { type: 'integer', default: 1.5 },
        b: { type: 'boolean', default: 'yes' },
        e: { type: 'string', enum: ['a'], default: 'z' },
        s: { type: 'string', maxLength: 1, default: 'long' },
      }),
    )!;
    assert.deepEqual(fields.map((f) => 'default' in f), [false, false, false, false, false]);
  });

  it('gives up on what it cannot show, without throwing', () => {
    const many = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`f${i}`, { type: 'string' }]));
    const bad: unknown[] = [
      undefined,
      'x',
      { type: 'array' },
      { type: 'object' },
      { type: 'object', properties: [] },
      schema(many),
      schema({ a: null }),
      schema({ a: { type: 'object', properties: {} } }),
      schema({ a: {} }),
      schema({ a: { type: ['string', 'null'] } }),
      schema({ a: { type: 'array', items: { type: 'string' } } }),
      schema({ a: { type: 'string', enum: [] } }),
      schema({ a: { type: 'string', enum: [1] } }),
      schema({ a: { type: 'string', enum: ['x', 'x'] } }),
      schema({ a: { type: 'string', oneOf: [null] } }),
      schema({ a: { type: 'number', enum: [1] } }),
      schema({ a: { type: 'string' } }, ['missing']),
      schema({ '': { type: 'string' } }),
    ];
    for (const value of bad) assert.equal(parseSchema(value), undefined, JSON.stringify(value));
  });

  it('keeps hostile names as plain keys', () => {
    const fields = parseSchema(JSON.parse('{"type":"object","properties":{"__proto__":{"type":"string"},"constructor":{"type":"boolean"}}}'))!;
    assert.deepEqual(fields.map((f) => f.name), ['__proto__', 'constructor']);
    assert.deepEqual(parseSchema(schema({})), []);
  });

  it('bounds the texts of the request and checks its URL', () => {
    const form = toElicitation(request({ message: 'm'.repeat(30_000), title: 't', displayName: 'D', description: 'x' }));
    assert.equal(form.message.length, 20_001);
    assert.equal(form.title, 't');
    assert.equal(form.mode === 'form' && form.fields, undefined);
    const url = toElicitation(request({ mode: 'url', url: 'https://example.com/a?b=1' }));
    assert.equal(url.mode === 'url' && url.link?.host, 'example.com');
    const bad = toElicitation(request({ mode: 'url', url: 'file:///etc/passwd' }));
    assert.equal(bad.mode === 'url' && bad.link, undefined);
  });
});

async function connect(elicit?: (request: Elicitation, signal: AbortSignal) => Promise<ElicitationReply>) {
  const context = setup({ broker: { request: async () => 'allow', ...(elicit ? { elicit } : {}) } });
  const turn = await context.begin();
  const ask = (value: object, signal = new AbortController().signal) =>
    turn.query.options.onElicitation!(value as never, { signal, requestId: 'r' });
  return { ...context, ...turn, ask };
}

const complete = (id: string, server = 'srv') => ({
  type: 'system', subtype: 'elicitation_complete', mcp_server_name: server, elicitation_id: id,
});

describe('onElicitation', () => {
  it('passes the request on and returns the reply', async () => {
    const seen: Elicitation[] = [];
    const { ask } = await connect(async (value) => {
      seen.push(value);
      return { action: 'accept', content: { a: 1 } };
    });
    const reply = await ask(request({ requestedSchema: schema({ a: { type: 'integer' } }) }));
    assert.deepEqual(reply, { action: 'accept', content: { a: 1 } });
    assert.equal(seen[0]!.server, 'srv');
  });

  it('declines without a panel, cancels on abort and on failure', async () => {
    assert.deepEqual(await (await connect()).ask(request()), { action: 'decline' });
    const failing = await connect(async () => {
      throw new Error('boom');
    });
    assert.deepEqual(await failing.ask(request()), { action: 'cancel' });
    const signals: AbortSignal[] = [];
    const waiting = await connect((_value, signal) => {
      signals.push(signal);
      return new Promise((resolve) => signal.addEventListener('abort', () => resolve({ action: 'accept' })));
    });
    const reply = waiting.ask(request());
    await waiting.session.reset();
    assert.deepEqual(await reply, { action: 'cancel' });
    assert.equal(signals[0]!.aborted, true);
    const aborted = new AbortController();
    aborted.abort();
    assert.deepEqual(await waiting.ask(request(), aborted.signal), { action: 'cancel' });
    assert.equal(signals.length, 1);
  });

  it('notes the completion of a URL request once, and only of a known one', async () => {
    const { ask, query, events } = await connect(async () => ({ action: 'accept' }));
    await ask(request({ mode: 'url', url: 'https://example.com/', elicitationId: 'e1' }));
    query.emit(complete('other'), complete('e1', 'else'), complete('e1'), complete('e1'));
    await tick();
    const notes = events.filter((event) => event.type === 'note');
    assert.equal(notes.length, 1);
    assert.match(notes[0]!.type === 'note' ? notes[0]!.text : '', /„srv” potwierdził/);
  });
});

const refusal = (extra: object = {}) => ({
  type: 'system',
  subtype: 'model_refusal_fallback',
  original_model: 'claude-sonnet-x',
  fallback_model: 'claude-opus-y',
  api_refusal_category: 'cyber',
  content: 'english',
  ...extra,
});

describe('refusals', () => {
  it('says what happened and moves the model picker', async () => {
    const { query, events, done } = await connect();
    query.emit(init(), refusal(), success());
    await done;
    const note = events.find((event) => event.type === 'note');
    assert.match(note?.type === 'note' ? note.text : '', /claude-sonnet-x odmówił.*cyber.*claude-opus-y/);
    assert.deepEqual(events.find((event) => event.type === 'model_changed'), { type: 'model_changed', model: 'claude-opus-y' });
  });

  it('leaves the model alone for a side task and without a fallback', async () => {
    const { query, events, done } = await connect();
    const none = { type: 'system', subtype: 'model_refusal_no_fallback', original_model: 'claude-sonnet-x', content: '' };
    query.emit(init(), refusal({ scope: 'local' }), none, success());
    await done;
    const notes = events.flatMap((event) => (event.type === 'note' ? [event.text] : []));
    assert.match(notes[0]!, /pobocznego.*nie zmienił/);
    assert.match(notes[1]!, /Żaden inny model.*Przeformułuj/);
    assert.equal(events.some((event) => event.type === 'model_changed'), false);
  });

  it('takes back what a later message replaces, once', async () => {
    const { query, events, done } = await connect();
    const tool = { type: 'tool_use', id: 't9', name: 'Bash', input: {} };
    query.emit(
      init(),
      messageStart('m1'),
      delta('refused'),
      assistant('m1', [text('refused')], { uuid: 'u1' }),
      assistant('m1', [tool], { uuid: 'u2' }),
      assistant('m2', [text('better')], { uuid: 'u3', supersedes: ['u1', 'unknown'] }),
      refusal({ retracted_message_uuids: ['u1', 'u2'] }),
      success(),
    );
    await done;
    assert.deepEqual(
      events.filter((event) => event.type === 'retract'),
      [
        { type: 'retract', text: 'refused', toolUseIds: [] },
        { type: 'retract', text: '', toolUseIds: ['t9'] },
      ],
    );
  });
});
