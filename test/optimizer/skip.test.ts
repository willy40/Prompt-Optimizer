import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createPromptOptimizer } from '../../src/optimizer';
import { skipReason } from '../../src/optimizer/skip';
import { config } from './helpers';

describe('skip rules', () => {
  it('skips everything when disabled, before the other rules', () => {
    for (const prompt of ['a long enough prompt', '/model opus', 'ok']) {
      assert.equal(skipReason(prompt, false, 5), 'disabled');
    }
  });

  it('recognizes slash commands', () => {
    const commands = [
      '/usage',
      '/model opus',
      '/compact\nkeep the plan',
      '  /clear  ',
      '/my-skill',
      '/my_skill x',
      '/plugin:do-it now',
      '/x',
    ];
    for (const prompt of commands) assert.equal(skipReason(prompt, true, 0), 'slash', prompt);
  });

  it('does not treat paths and other text as commands', () => {
    const prompts = ['/src/main.c popraw', '/main.c popraw', '/ usage', 'uruchom /usage', '//komentarz', '/usage, pokaż'];
    for (const prompt of prompts) assert.equal(skipReason(prompt, true, 0), undefined, prompt);
  });

  it('counts the trimmed length, inclusive of skipMaxLength', () => {
    assert.equal(skipReason('  abcde  \n', true, 5), 'short');
    assert.equal(skipReason('abcdef', true, 5), undefined);
    assert.equal(skipReason('   ', true, 0), 'short');
    assert.equal(skipReason('👍👍👍', true, 3), 'short');
  });

  it('never touches the key store, the disk or the network on a skip', async () => {
    const touched = (): never => {
      throw new Error('must not be called');
    };
    const cases = [
      { prompt: 'a long enough prompt', enabled: false, reason: 'disabled' },
      { prompt: '/usage', enabled: true, reason: 'slash' },
      { prompt: ' tak ', enabled: true, reason: 'short' },
    ] as const;
    for (const { prompt, enabled, reason } of cases) {
      const optimizer = createPromptOptimizer({
        // Unconfigured endpoint and an illegal prompt path must not matter.
        getConfig: () => config({ enabled, endpoint: '', systemPromptPath: '../x.md' }),
        keyStore: { get: touched, set: touched, clear: touched },
        getWorkspaceRoot: touched,
        defaultPromptPath: '/does/not/exist',
        env: {},
        fetch: touched,
      });
      const signal = AbortSignal.abort();
      assert.deepEqual(await optimizer.optimize(prompt, signal), { kind: 'skipped', reason });
    }
  });
});
