import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderHtml } from '../../src/panel/html';
import { presetOptions } from '../../src/webview/presetPicker';

const labels = (names: string[]) => presetOptions(names).map((option) => option.label);

describe('preset picker', () => {
  it('lists the default and then the files without extension', () => {
    assert.deepEqual(presetOptions(['review.md', 'Bugs.TXT']), [
      { value: '', label: 'Domyślny' },
      { value: 'review.md', label: 'review' },
      { value: 'Bugs.TXT', label: 'Bugs' },
    ]);
  });

  it('shows full names when labels would collide', () => {
    assert.deepEqual(labels(['a.md', 'a.txt', 'b.md', 'Domyślny.md']), ['Domyślny', 'a.md', 'a.txt', 'b', 'Domyślny.md']);
    assert.deepEqual(labels(['.md']), ['Domyślny', '.md']);
  });

  it('follows the optimizer toggle in the toolbar', () => {
    const html = renderHtml({ scriptUri: 's.js', styleUri: 's.css', cspSource: 'src:', nonce: 'N' });
    assert.match(html, /id="optimizer"> Optymalizacja<\/label>\s*<select id="preset" class="pill" aria-label="Preset optymalizacji"/);
    const picker = /<select id="preset"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1] ?? '';
    assert.deepEqual([...picker.matchAll(/<option value="([^"]*)">([^<]*)/g)].map((m) => [m[1], m[2]]), [['', 'Domyślny']]);
    assert.match(html, /id="save-selection" class="secondary" hidden/);
  });
});
