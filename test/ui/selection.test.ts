import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { answerSelection, clipboardKey } from '../../src/webview/selection';

/** A node is named by the answer holding it and its place there. */
const answerOf = (node: string) => (node.startsWith('-') ? null : node[0]!);
const select = (start: string, end: string, text = 'x', nothingBehind = false) =>
  answerSelection({ start, end, text }, answerOf, () => nothingBehind);

describe('selection of an answer', () => {
  it('takes text within one answer', () => {
    assert.equal(select('a1', 'a2', ' kod\n'), ' kod\n');
  });

  it('takes a selection that only touches the next element', () => {
    assert.equal(select('a1', 'b1', 'x', true), 'x');
    assert.equal(select('a1', '-usage', 'x', true), 'x');
  });

  it('refuses everything else', () => {
    assert.equal(select('a1', 'b1'), undefined);
    assert.equal(select('a1', '-log'), undefined);
    assert.equal(select('-log', 'a1', 'x', true), undefined);
    assert.equal(select('a1', 'a2', ' \n'), undefined);
    assert.equal(answerSelection(undefined, answerOf, () => true), undefined);
  });
});

describe('select all and copy keys', () => {
  it('takes Ctrl, or Cmd on macOS, with A and C, also with CapsLock', () => {
    assert.equal(clipboardKey({ key: 'a', ctrlKey: true }, false), 'select_all');
    assert.equal(clipboardKey({ key: 'C', ctrlKey: true }, false), 'copy');
    assert.equal(clipboardKey({ key: 'a', metaKey: true }, true), 'select_all');
    assert.equal(clipboardKey({ key: 'c', metaKey: true }, true), 'copy');
  });

  it('leaves every other key', () => {
    const ctrl = { key: 'c', ctrlKey: true };
    for (const event of [
      { key: 'c' },
      { key: 'v', ctrlKey: true },
      { ...ctrl, shiftKey: true },
      { ...ctrl, altKey: true },
      { ...ctrl, metaKey: true },
      { ...ctrl, isComposing: true },
      { ...ctrl, keyCode: 229 },
    ]) {
      assert.equal(clipboardKey(event, false), undefined);
    }
    assert.equal(clipboardKey(ctrl, true), undefined);
    assert.equal(clipboardKey({ key: 'c', metaKey: true }, false), undefined);
  });
});
