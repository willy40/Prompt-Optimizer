import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseWebviewMessage } from '../../src/panel/validate';
import { insertMention, mentionAt, pickerKey } from '../../src/webview/mention';

/** `|` marks the caret. */
const at = (marked: string) => mentionAt(marked.replace('|', ''), marked.indexOf('|'));

describe('mention at the caret', () => {
  it('starts at the beginning, after whitespace, a bracket or a quote', () => {
    for (const text of ['@ma|', 'see @ma|', 'a\n@ma|', '(@ma|', '"@ma|', "'@ma|", '„@ma|', '[@ma|', '`@ma|']) {
      assert.equal(at(text)?.query, 'ma', text);
    }
    assert.equal(at('@|')?.query, '');
    assert.equal(at('@types/no|')?.query, 'types/no');
  });

  it('is not an address, a finished mention or a caret elsewhere', () => {
    for (const text of ['user@ho|', 'a.b@c|', '@main.c |', '@a\n|', '|@a', '@"a b.c" |', 'zwykły tekst|']) {
      assert.equal(at(text), undefined, text);
    }
  });

  it('allows spaces inside quotes', () => {
    assert.deepEqual(at('x @"my di|'), { start: 2, end: 9, query: 'my di' });
    assert.deepEqual(at('@"my| dir.c" y'), { start: 0, end: 11, query: 'my' });
  });

  it('inserts over the whole token and puts the caret after a space', () => {
    const insert = (marked: string, path: string) => insertMention(marked.replace('|', ''), at(marked)!, path);
    assert.deepEqual(insert('see @ma|', 'src/main.c'), { text: 'see @src/main.c ', caret: 16 });
    assert.deepEqual(insert('(@ma|in.c) x', 'main.c'), { text: '(@main.c ) x', caret: 9 });
    assert.equal(insert('@| word', 'a.c').text, '@a.c word');
    assert.equal(insert('@|word', 'a.c').text, '@a.c word');
    assert.equal(insert('@"my| old" y', 'my dir/a.c').text, '@"my dir/a.c" y');
  });
});

describe('picker keys', () => {
  const open = { items: ['a'], pending: false };
  const none = { items: [], pending: false };
  const loading = { items: [], pending: true };

  it('moves, inserts and closes', () => {
    assert.equal(pickerKey({ key: 'ArrowDown' }, open), 'down');
    assert.equal(pickerKey({ key: 'ArrowUp' }, open), 'up');
    assert.equal(pickerKey({ key: 'Enter' }, open), 'insert');
    assert.equal(pickerKey({ key: 'Tab' }, open), 'insert');
    assert.equal(pickerKey({ key: 'Escape' }, none), 'close');
    assert.equal(pickerKey({ key: 'a' }, open), 'pass');
  });

  it('lets Enter send only when nothing can match', () => {
    assert.equal(pickerKey({ key: 'Enter' }, none), 'pass');
    assert.equal(pickerKey({ key: 'Enter' }, loading), 'wait');
    assert.equal(pickerKey({ key: 'Tab' }, loading), 'pass');
    assert.equal(pickerKey({ key: 'ArrowUp' }, none), 'pass');
  });

  it('leaves IME composition and modified keys alone', () => {
    for (const event of [
      { key: 'Enter', isComposing: true },
      { key: 'Enter', keyCode: 229 },
      { key: 'Enter', shiftKey: true },
      { key: 'Tab', shiftKey: true },
      { key: 'ArrowUp', ctrlKey: true },
    ]) {
      assert.equal(pickerKey(event, open), 'pass', JSON.stringify(event));
    }
  });
});

describe('file messages', () => {
  it('accepts plain local paths', () => {
    for (const path of ['src/a.c', './a.c', '../x/a.c', '/usr/include/a.h', 'C:\\x\\a.c', 'c:/x/a b.c', '\\x\\a.c']) {
      assert.deepEqual(parseWebviewMessage({ type: 'open_file', path, line: 3, extra: 1 }), {
        type: 'open_file',
        path,
        line: 3,
      });
    }
  });

  it('rejects UNC and device paths, schemes, control characters and bad lines', () => {
    for (const path of [
      '\\\\host\\share\\a.c',
      '//host/share/a.c',
      '\\/host/a.c',
      '/\\host/a.c',
      ' \\\\host\\a.c',
      '\\\\?\\C:\\a.c',
      '\\\\.\\pipe\\x',
      'file:///etc/passwd',
      'https://x/a.c',
      'vscode://x',
      'command:workbench.action.quit',
      'C:a.c',
      'a.c:stream',
      'a\0.c',
      'a\n.c',
      '',
      '  ',
      'a'.repeat(1001),
      5,
    ]) {
      assert.equal(parseWebviewMessage({ type: 'open_file', path }), undefined, String(path));
    }
    for (const line of [0, -1, 1.5, '3', NaN, 1e300]) {
      assert.equal(parseWebviewMessage({ type: 'open_file', path: 'a.c', line }), undefined, String(line));
    }
    assert.equal(parseWebviewMessage({ type: 'file_search', id: 1, query: 1, fresh: true }), undefined);
    assert.equal(parseWebviewMessage({ type: 'file_search', id: 0, query: '', fresh: true }), undefined);
  });
});
