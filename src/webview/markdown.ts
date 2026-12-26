// Minimal Markdown subset. Produces a plain tree; no HTML strings and no DOM.

import { linkTarget, type FileRef } from './fileRefs';

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'bold' | 'italic' | 'strike'; children: Inline[] }
  /** A link to a file; other links stay text, so nothing is opened externally. */
  | { type: 'file'; ref: FileRef; children: Inline[] };

export type Align = 'left' | 'center' | 'right';

export type Block =
  | { type: 'code'; lang: string; text: string }
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'heading'; children: Inline[] }
  | {
      type: 'list';
      /** The first line of each item. */
      items: Inline[][];
      /** First number of an ordered list; absent for bullets. */
      start?: number;
      /** Task list state per item, `null` for an item without a box. */
      checked?: (boolean | null)[];
      /** What follows the first paragraph of each item. */
      more?: Block[][];
    }
  | { type: 'quote'; blocks: Block[] }
  | { type: 'rule' }
  | { type: 'table'; align: (Align | null)[]; header: Inline[][]; rows: Inline[][][] };

const INLINE = [
    /`(?<code>[^`\n]+)`/u,
    // An italic pair may sit inside; a lone `*` may not, so globs such as `**/*.c` stay text.
    /\*\*(?<bold>(?:`[^`\n]*`|[^*`\n]|\*(?![\s*.\\/])[^*`\n]+(?<![\s\\/])\*)+)\*\*/u,
    /~~(?!\s)(?<strike>(?:`[^`\n]*`|[^~`\n])+)(?<!\s)~~/u,
    // Not inside words, globs or paths: `a * b`, `*.c`, `__init__`, `src/_old_/`.
    /(?<![\p{L}\p{N}*\\/])\*(?![\s*.\\/])(?<star>(?:`[^`\n]*`|[^*`\n])+)(?<![\s\\/])\*(?![\p{L}\p{N}*])/u,
    /(?<![\p{L}\p{N}_\\/.])_(?![\s_])(?<under>(?:`[^`\n]*`|[^_`\n])+)(?<![\s_])_(?![\p{L}\p{N}_\\/]|\.[\p{L}\p{N}])/u,
    /\[(?<label>(?:`[^`\n]*`|[^[\]`\n])+)\]\((?<target><[^<>\n]+>|(?:[^()\s]|\([^()\s]*\))+)\)/u,
]
  .map((part) => part.source)
  .join('|');

export function parseInline(source: string): Inline[] {
  const out: Inline[] = [];
  const text = (value: string) => {
    const last = out.at(-1);
    if (!value) return;
    if (last?.type === 'text') last.text += value;
    else out.push({ type: 'text', text: value });
  };
  // Lookbehinds need what is before, so the whole source is searched from a position.
  const pattern = new RegExp(INLINE, 'gu');
  let done = 0;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    text(source.slice(done, match.index));
    done = pattern.lastIndex;
    const { code, bold, strike, star, under, label = '', target = '' } = match.groups ?? {};
    const italic = star ?? under;
    if (code !== undefined) out.push({ type: 'code', text: code });
    else if (bold !== undefined) out.push({ type: 'bold', children: parseInline(bold) });
    else if (strike !== undefined) out.push({ type: 'strike', children: parseInline(strike) });
    else if (italic !== undefined) out.push({ type: 'italic', children: parseInline(italic) });
    else {
      const ref = linkTarget(target);
      if (ref) out.push({ type: 'file', ref, children: parseInline(label) });
      else {
        // Not a file: the bracket is text, and the rest is parsed as before.
        text('[');
        done = pattern.lastIndex = match.index + 1;
      }
    }
  }
  text(source.slice(done));
  return out;
}

const FENCE = /^(\s*)(`{3,}|~{3,})\s*([^`]*)$/;
const HEADING = /^ {0,3}#{1,6}\s+(.*)$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^([ \t]*)([-*+]|(\d{1,9})[.)])([ \t]+)(.*)$/;
const TASK = /^\[([ xX])\](?:\s+|$)/;
const DELIMITER = /^:?-+:?$/;
/** Deeper nesting of quotes and lists stays text. */
const MAX_DEPTH = 8;

const width = (space: string) => space.replace(/\t/g, '    ').length;
const indentOf = (line: string) => width(/^[ \t]*/.exec(line)![0]);

/** Removes up to `columns` of indentation. */
function dedent(line: string, columns: number): string {
  let i = 0;
  for (let removed = 0; removed < columns && (line[i] === ' ' || line[i] === '\t'); i++) {
    removed += line[i] === '\t' ? 4 : 1;
  }
  return line.slice(i);
}

/** Cells of a table row. A pipe that is escaped or inside inline code does not split. */
function cells(line: string): string[] {
  const out: string[] = [];
  let cell = '';
  const row = line.trim();
  for (let i = 0; i < row.length; i++) {
    const char = row[i]!;
    if (char === '\\' && row[i + 1] === '|') {
      cell += '|';
      i++;
    } else if (char === '`') {
      const end = row.indexOf('`', i + 1);
      if (end < 0) cell += char;
      else {
        cell += row.slice(i, end + 1).replace(/\\\|/g, '|');
        i = end;
      }
    } else if (char === '|') {
      out.push(cell);
      cell = '';
    } else cell += char;
  }
  out.push(cell);
  // The outer pipes are optional.
  if (row.startsWith('|')) out.shift();
  if (out.length && !out.at(-1)!.trim() && row.endsWith('|')) out.pop();
  return out.map((value) => value.trim());
}

/** The alignments, when `header` and `delimiter` start a table. */
function tableStart(header: string, delimiter: string): (Align | null)[] | undefined {
  if (!header.includes('|') || !delimiter.includes('|')) return undefined;
  const marks = cells(delimiter);
  if (!marks.length || !marks.every((mark) => DELIMITER.test(mark)) || cells(header).length !== marks.length) {
    return undefined;
  }
  return marks.map((mark) => {
    const left = mark.startsWith(':');
    if (mark.endsWith(':')) return left ? 'center' : 'right';
    return left ? 'left' : null;
  });
}

/** A row with the columns of the header; surplus cells stay in the last one, so no text is lost. */
function row(line: string, columns: number): Inline[][] {
  const values = cells(line);
  if (values.length > columns) values.push(values.splice(columns - 1).join(' | '));
  return Array.from({ length: columns }, (_, i) => parseInline(values[i] ?? ''));
}

/** The list that starts at `lines[from]`, and the index of the first line after it. */
function parseList(lines: string[], from: number, depth: number): { list: Block; next: number } {
  const first = ITEM.exec(lines[from]!)!;
  const indent = width(first[1]!);
  const ordered = first[3] !== undefined;
  const items: Inline[][] = [];
  const checked: (boolean | null)[] = [];
  const more: Block[][] = [];
  let i = from;
  let next = from;
  while (i < lines.length) {
    const item = ITEM.exec(lines[i]!);
    if (!item || RULE.test(lines[i]!)) break;
    const at = width(item[1]!);
    if (at < indent || at > indent + 1 || (item[3] !== undefined) !== ordered) break;
    const [, , marker = '', , space = '', rest = ''] = item;
    const content = at + marker.length + (space.length > 4 ? 1 : space.length);
    const task = TASK.exec(rest);
    checked.push(task ? task[1] !== ' ' : null);
    const body = [task ? rest.slice(task[0].length) : rest];
    let fence = FENCE.exec(body[0]!)?.[2];
    for (i++; i < lines.length; i++) {
      const line = lines[i]!;
      if (!fence && !line.trim()) {
        // A blank line stays in the item only when indented text follows.
        const after = lines.slice(i + 1).find((value) => value.trim());
        if (after === undefined || indentOf(after) < indent + 2) break;
      } else if (!fence && indentOf(line) < indent + 2) break;
      const text = dedent(line, content);
      body.push(text);
      const mark = FENCE.exec(text)?.[2];
      if (!fence) fence = mark;
      else if (mark?.startsWith(fence) && text.trim() === mark) fence = undefined;
    }
    const blocks = parseBlocks(body, depth + 1);
    const head = blocks[0]?.type === 'paragraph' ? (blocks.shift() as Extract<Block, { type: 'paragraph' }>) : undefined;
    items.push(head?.children ?? []);
    more.push(blocks);
    next = i;
    while (i < lines.length && !lines[i]!.trim()) i++;
  }
  return {
    list: {
      type: 'list',
      items,
      ...(ordered ? { start: Number(first[3]) } : {}),
      ...(checked.some((value) => value !== null) ? { checked } : {}),
      ...(more.some((blocks) => blocks.length) ? { more } : {}),
    },
    next,
  };
}

function parseBlocks(lines: string[], depth: number): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) {
      blocks.push({ type: 'paragraph', children: parseInline(paragraph.join('\n')) });
      paragraph = [];
    }
  };
  const nested = depth < MAX_DEPTH;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const [, indent = '', marker = '```', lang = ''] = fence;
      const code: string[] = [];
      // An unclosed fence (still streaming) runs to the end.
      for (i++; i < lines.length; i++) {
        const next = lines[i]!.trim();
        if (next.startsWith(marker) && next === next[0]!.repeat(next.length)) break;
        code.push(dedent(lines[i]!, width(indent)));
      }
      blocks.push({ type: 'code', lang: lang.trim(), text: code.join('\n') });
      continue;
    }
    const heading = HEADING.exec(line);
    const item = nested ? ITEM.exec(line) : null;
    const align = tableStart(line, lines[i + 1] ?? '');
    if (heading) {
      flush();
      blocks.push({ type: 'heading', children: parseInline(heading[1] ?? '') });
    } else if (align) {
      flush();
      const header = row(line, align.length);
      const rows: Inline[][][] = [];
      for (i += 2; i < lines.length; i++) {
        const next = lines[i]!;
        if (!next.includes('|') || FENCE.test(next) || HEADING.test(next) || QUOTE.test(next) || ITEM.test(next)) break;
        rows.push(row(next, align.length));
      }
      i--;
      blocks.push({ type: 'table', align, header, rows });
    } else if (RULE.test(line)) {
      flush();
      blocks.push({ type: 'rule' });
    } else if (nested && QUOTE.test(line)) {
      flush();
      const quoted: string[] = [];
      for (; i < lines.length && QUOTE.test(lines[i]!); i++) quoted.push(lines[i]!.replace(QUOTE, ''));
      i--;
      blocks.push({ type: 'quote', blocks: parseBlocks(quoted, depth + 1) });
    } else if (item && !(paragraph.length && item[3] !== undefined && Number(item[3]) !== 1)) {
      // Only `1.` may interrupt a paragraph, so a year that starts a line stays text.
      flush();
      const { list, next } = parseList(lines, i, depth);
      blocks.push(list);
      i = next - 1;
    } else if (!line.trim()) {
      flush();
    } else {
      paragraph.push(line);
    }
  }
  flush();
  return blocks;
}

export function parseMarkdown(source: string): Block[] {
  return parseBlocks(source.replace(/\r\n?/g, '\n').split('\n'), 0);
}
