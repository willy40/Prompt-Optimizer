import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { answerSelection } from '../../src/webview/selection';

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
