import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contextLabel, MAX_SELECTION_CHARS, pickEditorContext, readEditorContext, withContext } from '../../src/panel/editorContext';

function editor(text: string, start: [number, number], end: [number, number], scheme = 'file') {
  const at = ([line, character]: [number, number]) => ({ line, character });
  return {
    document: { uri: { scheme, fsPath: 'C:\\w\\main.c' }, getText: () => text },
    selection: { isEmpty: start[0] === end[0] && start[1] === end[1], start: at(start), end: at(end) },
  };
}

test('selection gives lines counted from 1, without the line after a whole-line selection', () => {
  assert.deepEqual(readEditorContext(editor('a\nb\n', [4, 0], [6, 0])), {
    path: 'C:\\w\\main.c',
    lines: { start: 5, end: 6 },
    text: 'a\nb\n',
  });
  assert.deepEqual(readEditorContext(editor('ab', [4, 1], [4, 3]))?.lines, { start: 5, end: 5 });
});

test('no or blank selection gives only the path', () => {
  assert.deepEqual(readEditorContext(editor('', [1, 1], [1, 1])), { path: 'C:\\w\\main.c' });
  assert.deepEqual(readEditorContext(editor('  \n', [1, 0], [2, 0])), { path: 'C:\\w\\main.c' });
});

test('a long selection is passed as a range', () => {
  const context = readEditorContext(editor('x'.repeat(MAX_SELECTION_CHARS + 1), [0, 0], [9, 5]))!;
  assert.equal(context.text, undefined);
  assert.match(withContext('p', context), /lines 1 to 10 of C:\\w\\main\.c\. .*read it from the file/);
});

test('editors without a file give no context', () => {
  assert.equal(readEditorContext(undefined), undefined);
  assert.equal(readEditorContext(editor('log', [0, 0], [0, 3], 'output')), undefined);
  assert.equal(readEditorContext(editor('', [0, 0], [0, 0], 'untitled')), undefined);
  assert.equal(readEditorContext(editor('new', [0, 0], [0, 3], 'untitled'))?.text, 'new');
});

test('labels', () => {
  assert.equal(contextLabel({ path: '/w/a.c' }), 'a.c');
  assert.equal(contextLabel({ path: 'C:\\w\\a.c', lines: { start: 2, end: 2 } }), 'a.c:2');
  assert.equal(contextLabel({ path: '/w/a.c', lines: { start: 2, end: 5 } }), 'a.c:2-5');
});

const file = { scheme: 'file', fsPath: 'C:\\w\\main.c' };
const none = {
  activeEditor: undefined,
  visibleEditors: [],
  activeTabUri: undefined,
  besideUris: [],
  lastFileUri: undefined,
};

test('the focused file editor wins over the active tab', () => {
  const picked = pickEditorContext({
    ...none,
    activeEditor: editor('ab', [1, 0], [1, 2]),
    activeTabUri: { scheme: 'file', fsPath: 'C:\\w\\other.c' },
  });
  assert.equal(picked?.path, file.fsPath);
});

test('without a focused file editor the active tab is used, with its selection when visible', () => {
  for (const activeEditor of [undefined, editor('log', [0, 0], [0, 3], 'output')]) {
    assert.deepEqual(pickEditorContext({ ...none, activeEditor, activeTabUri: file }), { path: file.fsPath });
    const visibleEditors = [editor('ab', [4, 1], [4, 3])];
    const picked = pickEditorContext({ ...none, activeEditor, visibleEditors, activeTabUri: file });
    assert.deepEqual(picked, { path: file.fsPath, lines: { start: 5, end: 5 }, text: 'ab' });
  }
});

test('no file tab in front means no context, even with a file visible elsewhere', () => {
  const visibleEditors = [editor('ab', [0, 0], [0, 2])];
  assert.equal(pickEditorContext(none), undefined);
  assert.equal(pickEditorContext({ ...none, visibleEditors }), undefined);
  assert.equal(pickEditorContext({ ...none, activeTabUri: { scheme: 'git', fsPath: file.fsPath } }), undefined);
});

test('behind a webview tab the file in front beside it is used, the last focused one first', () => {
  const other = { scheme: 'file', fsPath: 'C:\\w\\other.c' };
  // After a reload with another chat panel active there is no active editor.
  const visibleEditors = [editor('ab', [4, 1], [4, 3])];
  const picked = pickEditorContext({ ...none, visibleEditors, besideUris: [file] });
  assert.deepEqual(picked, { path: file.fsPath, lines: { start: 5, end: 5 }, text: 'ab' });
  assert.equal(pickEditorContext({ ...none, besideUris: [other, file] })?.path, other.fsPath);
  assert.equal(pickEditorContext({ ...none, besideUris: [other, file], lastFileUri: file })?.path, file.fsPath);
  assert.equal(pickEditorContext({ ...none, besideUris: [{ scheme: 'git', fsPath: file.fsPath }] }), undefined);
});
