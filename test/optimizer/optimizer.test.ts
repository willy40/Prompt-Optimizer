import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { OptimizeOutcome } from '../../src/types';
import { ENDPOINT, KEY, PROMPT, messages, reply, setup } from './helpers';

function error(outcome: OptimizeOutcome): string {
  assert.equal(outcome.kind, 'failed');
  const message = outcome.kind === 'failed' ? outcome.error : '';
  assert.ok(!message.includes(KEY), 'the key leaked into the error');
  return message;
}

describe('request', () => {
  it('posts the wrapped prompt with both auth headers', async () => {
    const { calls, run } = setup();
    assert.deepEqual(await run(`  ${PROMPT}\n`), { kind: 'optimized', text: 'przepisany' });

    assert.equal(calls.length, 1);
    const [call] = calls;
    assert.equal(call?.url, ENDPOINT);
    assert.equal(call?.init.method, 'POST');
    assert.equal(call?.init.redirect, 'error');
    assert.deepEqual(call?.init.headers, {
      'Content-Type': 'application/json',
      'api-key': KEY,
      Authorization: `Bearer ${KEY}`,
    });
    const body = JSON.parse(String(call?.init.body));
    assert.deepEqual(Object.keys(body), ['model', 'messages']);
    assert.equal(body.model, 'gpt-test');
    const [system, user] = messages(call);
    assert.equal(system?.role, 'system');
    assert.deepEqual(user, { role: 'user', content: `<user_prompt>\n${PROMPT}\n</user_prompt>` });
  });

  it('falls back to AZURE_OPENAI_ENDPOINT, the setting winning', async () => {
    const env = { AZURE_OPENAI_ENDPOINT: 'https://env.invalid/chat' };
    const fromEnv = setup({ config: { endpoint: '  ' }, deps: { env } });
    await fromEnv.run();
    assert.equal(fromEnv.calls[0]?.url, 'https://env.invalid/chat');

    const fromSetting = setup({ deps: { env } });
    await fromSetting.run();
    assert.equal(fromSetting.calls[0]?.url, ENDPOINT);
  });

  it('strips user_prompt tags and trims the reply', async () => {
    const { run } = setup({ respond: () => reply('  <user_prompt>\nzrób X\n</user_prompt>\n') });
    assert.deepEqual(await run(), { kind: 'optimized', text: 'zrób X' });
  });
});

describe('failures', () => {
  it('reports a missing endpoint without calling Azure', async () => {
    const { calls, run } = setup({ config: { endpoint: '' } });
    assert.match(error(await run()), /Brak adresu/);
    assert.equal(calls.length, 0);
  });

  it('reports a missing key without calling Azure', async () => {
    const keyStore = { get: async () => undefined, set: async () => {}, clear: async () => {} };
    const { calls, run } = setup({ deps: { keyStore } });
    assert.equal(
      error(await run()),
      'Brak klucza API usługi optymalizacji. Użyj polecenia "Set Azure API Key" lub ustaw OPENAI_KEY.',
    );
    assert.equal(calls.length, 0);
  });

  it('reports a key store that rejects', async () => {
    const reject = async (): Promise<never> => {
      throw new Error('locked');
    };
    const { run } = setup({ deps: { keyStore: { get: reject, set: reject, clear: reject } } });
    assert.match(error(await run()), /locked/);
  });

  it('reports HTTP errors with a truncated, redacted body', async () => {
    const body = `${'x'.repeat(190)}${KEY}${'y'.repeat(5000)}`;
    const { run } = setup({ respond: () => new Response(body, { status: 401 }) });
    const message = error(await run());
    assert.match(message, /HTTP 401/);
    assert.ok(!message.includes(KEY.slice(0, 8)));
    assert.ok(message.length < 600);
  });

  it('reports network errors with their cause and without the key', async () => {
    const { run } = setup({
      respond: () => {
        throw new TypeError(`invalid header Bearer ${KEY}`, { cause: new Error('ENOTFOUND') });
      },
    });
    const message = error(await run());
    assert.match(message, /połączenia/);
    assert.match(message, /ENOTFOUND/);
  });

  it('reports malformed JSON and unexpected shapes', async () => {
    for (const body of ['<html>', '']) {
      const { run } = setup({ respond: () => new Response(body) });
      assert.match(error(await run()), /niepoprawny JSON/);
    }
    for (const body of ['null', '{}', '{"choices":[]}', '{"choices":[{"message":{"content":7}}]}']) {
      const { run } = setup({ respond: () => new Response(body) });
      assert.match(error(await run()), /nieoczekiwanym formacie/);
    }
  });

  it('reports an empty reply', async () => {
    for (const content of ['', '  \n', '<user_prompt></user_prompt>', null]) {
      const { run } = setup({ respond: () => reply(content) });
      assert.match(error(await run()), /pustą/);
    }
  });

  const finished = (finishReason: unknown, content: string | null = 'częściowy tekst') => () =>
    new Response(JSON.stringify({ choices: [{ finish_reason: finishReason, message: { content } }] }));

  it('rejects a reply cut off by the length limit', async () => {
    const { run } = setup({ respond: finished('length') });
    assert.match(error(await run()), /uciętą/);
  });

  it('rejects a reply blocked by the content filter', async () => {
    for (const content of ['częściowy tekst', null]) {
      const { run } = setup({ respond: finished('content_filter', content) });
      assert.match(error(await run()), /filtr treści/);
    }
  });

  it('accepts other or missing finish_reason values', async () => {
    for (const reason of ['stop', 'something_else', null, undefined]) {
      const { run } = setup({ respond: finished(reason, 'całość') });
      assert.deepEqual(await run(), { kind: 'optimized', text: 'całość' });
    }
  });

  it('times out even if fetch ignores the signal, and aborts the request', async () => {
    const { calls, run } = setup({ config: { timeoutMs: 20 }, respond: () => new Promise<Response>(() => {}) });
    assert.match(error(await run()), /limit czasu.*20 ms/);
    assert.equal(calls[0]?.init.signal?.aborted, true);
  });

  it('covers reading the body with the timeout', async () => {
    for (const status of [200, 500]) {
      const { run } = setup({
        config: { timeoutMs: 20 },
        respond: () => new Response(new ReadableStream({ start() {} }), { status }),
      });
      assert.match(error(await run()), /limit czasu/);
    }
  });

  it('reports an abort during the request', async () => {
    const controller = new AbortController();
    const { calls, run } = setup({
      respond: (init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('AbortError')));
          controller.abort();
        }),
    });
    assert.match(error(await run(PROMPT, controller.signal)), /Anulowano/);
    assert.equal(calls[0]?.init.signal?.aborted, true);
  });

  it('does not call Azure when already aborted', async () => {
    const { calls, run } = setup();
    assert.match(error(await run(PROMPT, AbortSignal.abort())), /Anulowano/);
    assert.equal(calls.length, 0);
  });

  it('never rejects when the config itself throws', async () => {
    const { run } = setup({
      deps: {
        getConfig: () => {
          throw new Error('boom');
        },
      },
    });
    assert.match(error(await run()), /boom/);
  });
});
