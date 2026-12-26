import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseInline, parseMarkdown, type Block, type Inline } from '../../src/webview/markdown';

const TABLE = [
  '| Linia testu | Breakpoint w atabus_view.c | first |',
  '|---|---|---|',
  '| 1946, budowa widoku | v_enum:265 | root C: 0, potem SUB: 5 |',
  '| 1956, usunięcie A.TXT | v_renumber:818 i 827 | SUB 5 → 4, root D 6 → 5 |',
  '| 1960, nowy N.TXT | te same | SUB 4 → 5, root D 5 → 6 |',
  '| 1992, SUB do DIR | v_gap:865, atabus_view_moved:1340, v_renumber:818 | patrz niżej |',
].join('\n');

/** All text of a tree, in order. */
function plain(node: unknown): string {
  if (Array.isArray(node)) return node.map(plain).join('');
  if (!node || typeof node !== 'object') return '';
  const { text, children, items, more, blocks, header, rows } = node as Record<string, unknown>;
  return (typeof text === 'string' ? text : '') + [children, header, rows, items, more, blocks].map(plain).join('');
}

const t = (text: string): Inline => ({ type: 'text', text });
const p = (text: string): Block => ({ type: 'paragraph', children: [t(text)] });

function table(source: string) {
  const [block, ...rest] = parseMarkdown(source);
  assert.ok(block?.type === 'table' && !rest.length, source);
  return { align: block.align, header: block.header.map(plain), rows: block.rows.map((r) => r.map(plain)) };
}

describe('tables', () => {
  it("reads the user's table", () => {
    assert.deepEqual(table(TABLE), {
      align: [null, null, null],
      header: ['Linia testu', 'Breakpoint w atabus_view.c', 'first'],
      rows: [
        ['1946, budowa widoku', 'v_enum:265', 'root C: 0, potem SUB: 5'],
        ['1956, usunięcie A.TXT', 'v_renumber:818 i 827', 'SUB 5 → 4, root D 6 → 5'],
        ['1960, nowy N.TXT', 'te same', 'SUB 4 → 5, root D 5 → 6'],
        ['1992, SUB do DIR', 'v_gap:865, atabus_view_moved:1340, v_renumber:818', 'patrz niżej'],
      ],
    });
  });

  it('works without outer pipes and reads the alignment', () => {
    assert.deepEqual(table('a | b | c | d\n:-- | :-: | --: | ---\n1 | 2 | 3 | 4'), {
      align: ['left', 'center', 'right', null],
      header: ['a', 'b', 'c', 'd'],
      rows: [['1', '2', '3', '4']],
    });
    assert.deepEqual(table('| a |\n| - |\n| 1 |').rows, [['1']]);
  });

  it('keeps escaped pipes and pipes in inline code inside their cell', () => {
    const [block] = parseMarkdown('| a | b |\n|---|---|\n| x \\| y | `p|q \\| r` |');
    assert.ok(block?.type === 'table');
    assert.deepEqual(block.rows[0], [[t('x | y')], [{ type: 'code', text: 'p|q | r' }]]);
  });

  it('fills short rows and keeps the surplus of long ones', () => {
    assert.deepEqual(table('|a|b|\n|-|-|\n|1|\n|1|2|3|4|').rows, [
      ['1', ''],
      ['1', '2 | 3 | 4'],
    ]);
  });

  it('formats cells', () => {
    const [block] = parseMarkdown('|a|\n|-|\n|**b** *i* `c` [f](src/a.c#L2)|');
    assert.ok(block?.type === 'table');
    assert.deepEqual(block.rows[0]![0]!.map((inline) => inline.type), ['bold', 'text', 'italic', 'text', 'code', 'text', 'file']);
  });

  it('starts right after a paragraph and may come several times', () => {
    const blocks = parseMarkdown('Wynik:\n|a|\n|-|\n|1|\n\ntekst\n\n|b|\n|-|\nkoniec');
    assert.deepEqual(blocks.map((block) => block.type), ['paragraph', 'table', 'paragraph', 'table', 'paragraph']);
  });

  it('leaves text with pipes alone', () => {
    for (const source of ['a | b', 'ls | grep x\ncat | wc', '| a | b |\n| 1 | 2 |', 'a | b\n---', '|a|b|\n|---|']) {
      assert.ok(!parseMarkdown(source).some((block) => block.type === 'table'), source);
      assert.match(plain(parseMarkdown(source)), /[a1]/);
    }
    assert.deepEqual(parseMarkdown('```\n|a|\n|-|\n```'), [{ type: 'code', lang: '', text: '|a|\n|-|' }]);
  });

  it('streams without losing text or falling back from a table', () => {
    let tables = false;
    const words = (value: string) => value.replace(/[|\s:-]/g, '');
    for (let end = 0; end <= TABLE.length; end++) {
      const prefix = TABLE.slice(0, end);
      const blocks = parseMarkdown(prefix);
      const isTable = blocks[0]?.type === 'table';
      assert.ok(!tables || isTable, prefix);
      tables = isTable;
      assert.ok(blocks.length <= 1, prefix);
      assert.equal(words(plain(blocks)), words(prefix), prefix);
    }
    assert.ok(tables);
  });
});

describe('lists', () => {
  it('nests and keeps the numbers', () => {
    assert.deepEqual(parseMarkdown('1. a\n   - b\n   - c\n2. d'), [
      {
        type: 'list',
        items: [[t('a')], [t('d')]],
        start: 1,
        more: [[{ type: 'list', items: [[t('b')], [t('c')]] }], []],
      },
    ]);
  });

  it('continues the numbers after a code block', () => {
    assert.deepEqual(parseMarkdown('1. a\n\n```sh\nmake\n```\n\n2. b'), [
      { type: 'list', items: [[t('a')]], start: 1 },
      { type: 'code', lang: 'sh', text: 'make' },
      { type: 'list', items: [[t('b')]], start: 2 },
    ]);
  });

  it('keeps paragraphs and fenced code inside an item', () => {
    const [list] = parseMarkdown('1. a\n\n   drugi akapit\n\n   ```c\n   if (x) {\n\n     y();\n   }\n   ```\n\n2. b');
    assert.deepEqual(list, {
      type: 'list',
      items: [[t('a')], [t('b')]],
      start: 1,
      more: [[p('drugi akapit'), { type: 'code', lang: 'c', text: 'if (x) {\n\n  y();\n}' }], []],
    });
  });

  it('reads an unclosed fence of an item while streaming', () => {
    const [list] = parseMarkdown('- a\n  ```\n  x');
    assert.ok(list?.type === 'list');
    assert.deepEqual(list.more, [[{ type: 'code', lang: '', text: 'x' }]]);
  });

  it('reads task boxes', () => {
    assert.deepEqual(parseMarkdown('- [x] a\n- [ ] b\n- c'), [
      { type: 'list', items: [[t('a')], [t('b')], [t('c')]], checked: [true, false, null] },
    ]);
  });

  it('ends at a plain line and does not let a year interrupt a paragraph', () => {
    assert.deepEqual(parseMarkdown('- a\ndalej'), [{ type: 'list', items: [[t('a')]] }, p('dalej')]);
    assert.deepEqual(parseMarkdown('w roku\n1986. Koniec'), [p('w roku\n1986. Koniec')]);
  });

  it('bounds the nesting', () => {
    assert.match(plain(parseMarkdown(`${'> '.repeat(2000)}x`)), /x$/);
    const deep = Array.from({ length: 200 }, (_, i) => `${'  '.repeat(i)}- n${i}`).join('\n');
    assert.match(plain(parseMarkdown(deep)), /n199/);
  });
});

describe('other constructs', () => {
  it('reads quotes and rules', () => {
    assert.deepEqual(parseMarkdown('> a\n> - b\n\n---\n* * *'), [
      { type: 'quote', blocks: [p('a'), { type: 'list', items: [[t('b')]] }] },
      { type: 'rule' },
      { type: 'rule' },
    ]);
  });

  it('reads italic and strikethrough', () => {
    assert.deepEqual(parseInline('*a* _b c_ ~~d~~ **e *f* g**'), [
      { type: 'italic', children: [t('a')] },
      t(' '),
      { type: 'italic', children: [t('b c')] },
      t(' '),
      { type: 'strike', children: [t('d')] },
      t(' '),
      { type: 'bold', children: [t('e '), { type: 'italic', children: [t('f')] }, t(' g')] },
    ]);
  });

  it('leaves globs, names and arithmetic alone', () => {
    for (const source of [
      '*.c i *.h',
      'src/**/*.ts oraz test/**/*.ts',
      'a * b * c',
      'snake_case_name, __init__, atabus_view_moved',
      'src/_old_/a.c',
      '~/a i ~/b',
    ]) {
      assert.deepEqual(parseInline(source), [t(source)], source);
    }
  });

  it('reads a fence of tildes', () => {
    assert.deepEqual(parseMarkdown('~~~py\n```\n~~~'), [{ type: 'code', lang: 'py', text: '```' }]);
  });
});
