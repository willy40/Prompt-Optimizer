import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import { KEY, reply, setup, type Setup } from './helpers';

const ADDRESS = 'Adres: https://example.invalid/openai/chat/completions';
const SETTING = 'Źródło adresu: ustawienie promptOptimizer.azure.endpoint';

async function error(options: Setup): Promise<string> {
  const outcome = await setup(options).run();
  assert.equal(outcome.kind, 'failed');
  return outcome.kind === 'failed' ? outcome.error : '';
}

/** Address, model and source, and nothing of the query. */
function assertTarget(message: string): void {
  assert.ok(message.includes(`${ADDRESS}\nModel/deployment: gpt-test\n${SETTING}`), message);
  assert.doesNotMatch(message, /api-version/);
}

const status = (code: number, body = ''): Setup => ({ respond: () => new Response(body, { status: code }) });

const fails = (failure: Error): Setup => ({
  respond: () => {
    throw failure;
  },
});

describe('error reports', () => {
  it('names the status, the address, the model and the source, with a hint that fits', async () => {
    const hints: [number, RegExp][] = [
      [400, /odrzuciła żądanie: sprawdź nazwę modelu/],
      [401, /klucz API/],
      [403, /klucz API/],
      [404, /pełny adres chat completions.*nazwę modelu/],
      [429, /limit zapytań/],
      [500, /po stronie usługi/],
      [503, /po stronie usługi/],
    ];
    for (const [code, hint] of hints) {
      const message = await error(status(code));
      assert.ok(message.startsWith(`Błąd usługi optymalizacji (HTTP ${code}).\n`), message);
      assert.match(message, hint);
      assert.doesNotMatch(message, /Azure OpenAI/);
      assertTarget(message);
    }
    const teapot = await error(status(418));
    assert.equal(teapot.split('\n').length, 4);
  });

  it('shows the message of the service', async () => {
    const bodies = [
      JSON.stringify({ error: { message: 'model not found', code: 404 } }),
      JSON.stringify([{ error: { message: 'model not found', status: 'NOT_FOUND' } }]),
      JSON.stringify({ message: 'model not found' }),
      JSON.stringify({ error: 'model not found' }),
    ];
    for (const body of bodies) {
      assert.match(await error(status(404, body)), /\(HTTP 404\): model not found\n/);
    }
    assert.match(await error(status(404, 'Resource\n  not found')), /: Resource not found\n/);
  });

  it('does not dump an HTML page', async () => {
    const page = '<!DOCTYPE html><html><body><h1>Not Found</h1></body></html>';
    for (const options of [status(404, page), { respond: () => new Response(page) }]) {
      const message = await error(options);
      assert.match(message, /stronę HTML/);
      assert.doesNotMatch(message, /<|Not Found/);
      assertTarget(message);
    }
  });

  it('says where the address came from', async () => {
    const env = { AZURE_OPENAI_ENDPOINT: 'https://env.invalid/v1/chat/completions?key=abc' };
    const message = await error({ ...status(404), config: { endpoint: '' }, deps: { env } });
    assert.ok(message.includes('Adres: https://env.invalid/v1/chat/completions\n'), message);
    assert.match(message, /Źródło adresu: zmienna AZURE_OPENAI_ENDPOINT$/);
  });

  it('names the target on connection errors, with a hint', async () => {
    const causes: [string, RegExp][] = [
      ['getaddrinfo ENOTFOUND example.invalid', /Nie znaleziono hosta/],
      ['connect ECONNREFUSED 127.0.0.1:1', /odrzucił połączenie/],
      ['unexpected redirect', /przekierowuje/],
    ];
    for (const [cause, hint] of causes) {
      const message = await error(fails(new TypeError('fetch failed', { cause: new Error(cause) })));
      assert.ok(message.includes(`fetch failed (${cause})`), message);
      assert.match(message, hint);
      assertTarget(message);
    }
  });

  it('names the target on timeout and on unusable replies', async () => {
    assertTarget(await error({ config: { timeoutMs: 20 }, respond: () => new Promise<Response>(() => {}) }));
    for (const respond of [() => new Response('{'), () => new Response('{}'), () => reply('')]) {
      const message = await error({ respond });
      assert.doesNotMatch(message, /Azure OpenAI/);
      assertTarget(message);
    }
  });

  it('reports an address that is not a URL without quoting it', async () => {
    for (const endpoint of [KEY, 'example.invalid/chat', 'file:///etc/passwd', 'https://']) {
      const { calls, run } = setup({ config: { endpoint } });
      const outcome = await run();
      const message = outcome.kind === 'failed' ? outcome.error : '';
      assert.match(message, /Nieprawidłowy adres/);
      assert.ok(message.includes(SETTING));
      assert.ok(!message.includes(KEY) && !message.includes('passwd'));
      assert.equal(calls.length, 0);
    }
  });
});

describe('keys never appear', () => {
  const secret = 'sk/ab+cd="ef\\gh 0123456789';
  const forms = [secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)];
  const keyStore = { get: async () => secret, set: async () => {}, clear: async () => {} };
  const assertClean = (message: string, ...more: string[]) => {
    for (const form of [...forms, ...more, encodeURIComponent(secret).toLowerCase(), 'sk/ab', 'sk%2Fab']) {
      assert.ok(!message.includes(form), `${form} in ${message}`);
    }
  };

  it('in any form of a reply, a connection error or the model name', async () => {
    const echo = forms.join(' | ');
    const bodies = [echo, JSON.stringify({ error: { message: echo } }), JSON.stringify([{ error: { message: echo } }])];
    for (const body of [...bodies, JSON.stringify({ detail: secret })]) {
      assertClean(await error({ ...status(401, body), deps: { keyStore } }));
    }
    assertClean(await error({ ...fails(new TypeError(`bad header ${echo}`)), deps: { keyStore } }));
    assertClean(await error({ ...status(404), config: { deployment: secret }, deps: { keyStore } }));
  });

  it('in the address: userinfo, path, query and fragment', async () => {
    const endpoint = `https://user:pass-word-1@example.invalid/v1/${KEY}/chat?key=query-secret-1&v=2#frag-secret`;
    const hidden = ['pass-word-1', 'query-secret-1', 'frag-secret', KEY];
    const full = `failed for ${endpoint} and https://u:p@other.invalid/x?sig=zzz`;
    for (const options of [status(404, `bad ${endpoint} query-secret-1`), fails(new TypeError(full)), status(500, full)]) {
      const message = await error({ ...options, config: { endpoint } });
      assert.ok(message.includes('Adres: https://example.invalid/v1/***/chat\n'), message);
      for (const part of [...hidden, 'u:p@', 'zzz', 'user:']) assert.ok(!message.includes(part), message);
    }
  });

  it('cut by the length limit', async () => {
    const message = await error(status(400, `${'x'.repeat(290)}${KEY}`));
    assert.ok(!message.includes(KEY.slice(0, 6)), message);
  });
});

describe('against a local server', () => {
  it('reports the reply of a real fetch, and a redirect', async () => {
    const server = createServer((request, response) => {
      if (request.url?.startsWith('/moved')) response.writeHead(302, { location: '/elsewhere' }).end();
      else response.writeHead(404, { 'content-type': 'application/json' }).end('[{"error":{"message":"no such model"}}]');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const run = (path: string) => error({ config: { endpoint: `${base}${path}` }, deps: { fetch: globalThis.fetch } });
      const missing = await run('/v1/chat/completions?key=hidden-value');
      assert.match(missing, /\(HTTP 404\): no such model\n/);
      assert.ok(missing.includes(`Adres: ${base}/v1/chat/completions\n`));
      assert.doesNotMatch(missing, /hidden-value/);
      assert.match(await run('/moved'), /połączenia.*redirect[^]*przekierowuje/);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});

