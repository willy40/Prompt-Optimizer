import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findFileRefs, linkTarget, type RefContext } from '../../src/webview/fileRefs';
import { parseInline } from '../../src/webview/markdown';

/** `[linked text]` -> `path`, `path:line` or `path:line-end`. */
const found = (text: string, context?: RefContext) =>
  findFileRefs(text, context).map(({ start, end, path, line, endLine }) => {
    const target = `${path}${line === undefined ? '' : `:${line}`}${endLine === undefined ? '' : `-${endLine}`}`;
    return `[${text.slice(start, end)}] ${target}`;
  });
const targets = (text: string, context?: RefContext) => found(text, context).map((entry) => entry.split('] ')[1]);

describe('file references', () => {
  const positive: [string, string[]][] = [
    ['see src/a.c:12 now', ['src/a.c:12']],
    ['a.c:12', ['a.c:12']],
    ['w src/a.c:12-20.', ['src/a.c:12-20']],
    ['src/a.c:12:5', ['src/a.c:12']],
    ['src/a.c#L12', ['src/a.c:12']],
    ['src/a.c#L12-L20', ['src/a.c:12-20']],
    ['src/a.c (linia 12)', ['src/a.c:12']],
    ['a.c (line 12),', ['a.c:12']],
    ['a.c (linie 12-14)', ['a.c:12-14']],
    ['/usr/include/stdio.h:33', ['/usr/include/stdio.h:33']],
    ['C:\\proj\\src\\a.c:7', ['C:\\proj\\src\\a.c:7']],
    ['d:/proj/a.c', ['d:/proj/a.c']],
    ['../inc/a.h:3', ['../inc/a.h:3']],
    ['| src/a.c:1 | b.h:2 |', ['src/a.c:1', 'b.h:2']],
    ['(src/a.c:12), "b.c:3"; **c.c:4**', ['src/a.c:12', 'b.c:3', 'c.c:4']],
    ['Plik src/drivers/uart.c.', ['src/drivers/uart.c']],
    ['Makefile:12 i build/Makefile:3', ['Makefile:12', 'build/Makefile:3']],
    ['src/żółć.c:2', ['src/żółć.c:2']],
  ];
  for (const [text, expected] of positive) {
    it(`finds them in ${text}`, () => assert.deepEqual(targets(text), expected));
  }

  it('links each further line of a file to its number', () => {
    assert.deepEqual(found('src/a.c:12, 34, 56'), [
      '[src/a.c:12] src/a.c:12',
      '[34] src/a.c:34',
      '[56] src/a.c:56',
    ]);
    assert.deepEqual(targets('a.c:1, 5-9 i 20.'), ['a.c:1', 'a.c:5-9', 'a.c:20']);
    assert.deepEqual(targets('a.c:1, 34, 56 oraz b.c:2'), ['a.c:1', 'a.c:34', 'a.c:56', 'b.c:2']);
    assert.deepEqual(found('a.c (line 12) i'), ['[a.c (line 12)] a.c:12']);
    assert.deepEqual(targets('a.c (linie 3, 8)'), ['a.c:3', 'a.c:8']);
    assert.deepEqual(targets('a.c:12, 3 razy'), ['a.c:12']);
    assert.deepEqual(targets('a.c:12, 1.5'), ['a.c:12']);
  });

  it('avoids false positives', () => {
    for (const text of [
      'http://example.com/a/b.c:12',
      'https://github.com/x/y/blob/main/a.c#L3',
      'www.example.com/a.html',
      'github.com/x/a.c',
      'example.com:80',
      'localhost:3000',
      'obj.method',
      'obj.method() i a/b.method()',
      'console.log',
      'main.c',
      'wersja 1.2.3 i v1.2.3',
      'o 12:30',
      'proporcja 16:9',
      'TCP/IP i and/or, e.g. w/o',
      'user@host.com',
      '\\\\server\\share\\a.c:3',
      '//server/share/a.c:3',
      'file:///tmp/a.c',
      'a.c:0',
    ]) {
      assert.deepEqual(found(text), [], text);
    }
  });

  it('takes a file-like name alone in inline code only', () => {
    assert.deepEqual(targets('main.c', 'code'), ['main.c']);
    assert.deepEqual(targets('Makefile', 'code'), ['Makefile']);
    assert.deepEqual(targets('src/a.c:12', 'code'), ['src/a.c:12']);
    assert.deepEqual(targets('my dir/a b.c:4', 'code'), ['my dir/a b.c:4']);
    assert.deepEqual(targets('src/my dir/a b.c', 'code'), ['src/my dir/a b.c']);
    for (const text of ['obj.method', 'console.log', '1.2.3', 'ctx->len', 'foo()', '.c', '12:30']) {
      assert.deepEqual(found(text, 'code'), [], text);
    }
    assert.deepEqual(targets('gcc -c src/a.c', 'code'), ['src/a.c']);
    assert.deepEqual(targets('make src/a.o', 'code'), ['src/a.o']);
  });

  it('takes only path:line forms in fenced code', () => {
    const grep = 'src/a.c:12:    x = f(a.b, 1);\ninc/b.h:3:#define X\n#include "drv/uart.h"\nat 12:30 x.y';
    assert.deepEqual(targets(grep, 'pre'), ['src/a.c:12', 'inc/b.h:3']);
  });

  it('reads Markdown link targets', () => {
    assert.deepEqual(linkTarget('src/a.c#L12'), { path: 'src/a.c', line: 12 });
    assert.deepEqual(linkTarget('src/a.c:12-14'), { path: 'src/a.c', line: 12, endLine: 14 });
    assert.deepEqual(linkTarget('<my dir/a.c>'), { path: 'my dir/a.c' });
    assert.deepEqual(linkTarget('my%20dir/a.c#L2'), { path: 'my dir/a.c', line: 2 });
    assert.deepEqual(linkTarget('main.c'), { path: 'main.c' });
    for (const target of [
      'javascript:1',
      'http://x/a.c',
      'file:///a.c',
      'command:x',
      '//host/a.c',
      '%5C%5Chost%5Ca.c',
      '#anchor',
      'x',
    ]) {
      assert.equal(linkTarget(target), undefined, target);
    }
    assert.deepEqual(parseInline('[`a.c:12`](src/a.c#L12)'), [
      { type: 'file', ref: { path: 'src/a.c', line: 12 }, children: [{ type: 'code', text: 'a.c:12' }] },
    ]);
    assert.deepEqual(parseInline('[`a`](http://x) arr[i](x)'), [
      { type: 'text', text: '[' },
      { type: 'code', text: 'a' },
      { type: 'text', text: '](http://x) arr[i](x)' },
    ]);
  });
});
