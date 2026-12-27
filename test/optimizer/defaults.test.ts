import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { setup } from './helpers';

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
const MODEL = 'gemini-3.5-flash-lite';
const file = (name: string) => readFile(path.join(__dirname, '../..', name), 'utf8');

describe('default rewrite service', () => {
  it('is Gemini in package.json, the endpoint staying machine scoped', async () => {
    const { properties } = JSON.parse(await file('package.json')).contributes.configuration;
    assert.equal(properties['promptOptimizer.azure.endpoint'].default, ENDPOINT);
    assert.equal(properties['promptOptimizer.azure.endpoint'].scope, 'machine');
    assert.equal(properties['promptOptimizer.azure.deployment'].default, MODEL);
  });

  it('has the same fallback values in the extension', async () => {
    const source = await file('src/extension.ts');
    assert.ok(source.includes(`'${ENDPOINT}'`));
    assert.ok(source.includes(`'${MODEL}'`));
  });

  it('gives way to AZURE_OPENAI_ENDPOINT when the setting is empty', async () => {
    const env = { AZURE_OPENAI_ENDPOINT: 'https://env.invalid/chat' };
    const { calls, run } = setup({ config: { endpoint: '' }, deps: { env } });
    await run();
    assert.equal(calls[0]?.url, env.AZURE_OPENAI_ENDPOINT);
  });
});
