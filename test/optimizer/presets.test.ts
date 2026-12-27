import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createPromptPresets } from '../../src/optimizer';
import { isPresetName } from '../../src/optimizer/presets';
import { DEFAULT_PROMPT, messages, setup } from './helpers';

let root = '';
let dir = '';

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'presets-'));
  dir = path.join(root, '.vscode', 'prompts');
  await mkdir(path.join(dir, 'sub.md'), { recursive: true });
  const files = {
    'zeta.md': 'Z',
    'Beta.TXT': 'B',
    'alfa.md': 'A ${brevityRule} B ${brevityRule}',
    'empty.md': ' \r\n\t\n',
    '.hidden.md': 'H',
    'notes.json': '{}',
    'sub.md/inner.md': 'I',
  };
  for (const [name, text] of Object.entries(files)) await writeFile(path.join(dir, name), text);
  await writeFile(path.join(root, '.vscode', 'optimizer-prompt.md'), 'WORKSPACE');
});

after(() => rm(root, { recursive: true, force: true }));

const list = (workspace: string | undefined) => createPromptPresets({ getWorkspaceRoot: () => workspace }).list();

async function run(preset: string | undefined, workspace: string | undefined = root, brevityRule = 'Krótko.') {
  const { calls, run: optimize } = setup({
    config: { preset, brevityRule },
    deps: { getWorkspaceRoot: () => workspace },
  });
  const outcome = await optimize();
  return { outcome, calls, system: calls[0] ? messages(calls[0])[0]?.content : undefined };
}

describe('preset list', () => {
  it('lists the .md and .txt files of the folder itself, sorted ignoring case', async () => {
    assert.deepEqual(await list(root), ['alfa.md', 'Beta.TXT', 'empty.md', 'zeta.md']);
  });

  it('is empty without a workspace, a folder or a readable folder', async () => {
    assert.deepEqual(await list(undefined), []);
    assert.deepEqual(await list(path.join(root, 'none')), []);
    // A file where the folder should be.
    const other = path.join(root, 'other');
    await mkdir(path.join(other, '.vscode'), { recursive: true });
    await writeFile(path.join(other, '.vscode', 'prompts'), 'x');
    assert.deepEqual(await list(other), []);
  });

  it('accepts plain file names only', () => {
    for (const name of ['a.md', 'A.MD', 'mój preset.txt', `${'a'.repeat(252)}.md`]) {
      assert.ok(isPresetName(name), name);
    }
    const bad = ['', '.', '..', '.a.md', '../a.md', 'x/a.md', 'x\\a.md', 'C:a.md', 'a\n.md', 'a\0.md', 'a.json', 'md'];
    for (const name of [...bad, `${'a'.repeat(253)}.md`]) assert.ok(!isPresetName(name), JSON.stringify(name));
  });
});

describe('preset as system prompt', () => {
  it('replaces the workspace prompt and substitutes ${brevityRule} literally', async () => {
    assert.equal((await run('alfa.md', root, '$& $1')).system, 'A $& $1 B $& $1');
    assert.equal((await run('zeta.md')).system, 'Z');
  });

  it('leaves the default behaviour alone without a preset', async () => {
    assert.equal((await run(undefined)).system, 'WORKSPACE');
    const { calls, run: optimize } = setup();
    await optimize();
    assert.equal(messages(calls[0])[0]?.content, await readFile(DEFAULT_PROMPT, 'utf8'));
  });

  it('fails without calling the service when the preset cannot be used', async () => {
    const cases: [string, string | undefined][] = [
      ['missing.md', root],
      ['alfa.md', undefined],
      ['alfa.md', path.join(root, 'none')],
      ['../optimizer-prompt.md', root],
      ['', root],
      ['empty.md', root],
      ['sub.md', root],
    ];
    for (const [preset, workspace] of cases) {
      const { calls, run: optimize } = setup({ config: { preset }, deps: { getWorkspaceRoot: () => workspace } });
      const outcome = await optimize();
      assert.equal(outcome.kind, 'failed', preset);
      assert.ok(outcome.kind === 'failed' && outcome.error.includes(`"${preset}"`), preset);
      assert.equal(calls.length, 0);
    }
  });
});
