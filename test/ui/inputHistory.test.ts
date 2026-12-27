import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { historyKey, InputHistory, MAX_HISTORY } from '../../src/webview/inputHistory';

function filled(...entries: string[]): InputHistory {
  const history = new InputHistory();
  for (const entry of entries) history.add(entry);
  return history;
}

describe('input history', () => {
  it('takes plain arrows only', () => {
    assert.equal(historyKey({ key: 'ArrowUp' }), 'up');
    assert.equal(historyKey({ key: 'ArrowDown' }), 'down');
    for (const extra of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { isComposing: true }, { keyCode: 229 }]) {
      assert.equal(historyKey({ key: 'ArrowUp', ...extra }), undefined);
    }
    assert.equal(historyKey({ key: 'Enter' }), undefined);
  });

  it('goes back and returns to the draft', () => {
    const history = filled('one', 'two');
    assert.deepEqual(history.move('up', 'draft', 0, 0), { text: 'two', caret: 0 });
    assert.deepEqual(history.move('up', 'two', 0, 0), { text: 'one', caret: 0 });
    assert.equal(history.move('up', 'one', 0, 0), 'stay');
    assert.deepEqual(history.move('down', 'one', 0, 0), { text: 'two', caret: 3 });
    assert.deepEqual(history.move('down', 'two', 3, 3), { text: 'draft', caret: 5 });
    assert.equal(history.move('down', 'draft', 5, 5), undefined);
  });

  it('leaves the arrows to the text otherwise', () => {
    const history = filled('a\nb');
    assert.equal(history.move('up', 'typed', 2, 2), undefined);
    assert.equal(history.move('up', 'typed', 5, 5), undefined);
    assert.equal(history.move('up', 'typed', 0, 5), undefined);
    assert.equal(history.move('down', '', 0, 0), undefined);
    history.move('up', '', 0, 0);
    assert.equal(history.move('down', 'a\nb', 1, 1), undefined);
    assert.equal(history.move('up', 'a\nb', 2, 2), undefined);
    assert.equal(new InputHistory().move('up', '', 0, 0), undefined);
  });

  it('ends browsing when the entry is edited or the input replaced', () => {
    const history = filled('one', 'two');
    history.move('up', '', 0, 0);
    assert.equal(history.move('down', 'two!', 4, 4), undefined);
    assert.deepEqual(history.move('up', 'two!', 0, 0), { text: 'two', caret: 0 });
    assert.deepEqual(history.move('down', 'two', 0, 0), { text: 'two!', caret: 4 });
    history.move('up', '', 0, 0);
    history.reset();
    assert.equal(history.move('down', 'two', 3, 3), undefined);
  });

  it('skips repeats, keeps the newest and can be cleared', () => {
    const history = filled('a', 'a');
    history.move('up', '', 0, 0);
    assert.equal(history.move('up', 'a', 0, 0), 'stay');
    history.clear();
    assert.equal(history.move('up', '', 0, 0), undefined);
    for (let i = 0; i <= MAX_HISTORY; i++) history.add(String(i));
    let value = '';
    for (let step = history.move('up', value, 0, 0); typeof step === 'object'; step = history.move('up', value, 0, 0)) {
      value = step.text;
    }
    assert.equal(value, '1');
  });
});
