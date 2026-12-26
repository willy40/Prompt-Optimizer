// DOM builders. Untrusted text only ever goes through textContent and text nodes.

import { findFileRefs, type FileRef, type RefContext } from './fileRefs';
import { formatToolInput } from './format';
import { parseMarkdown, type Block, type Inline } from './markdown';

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function button(label: string, onClick: () => void, className?: string): HTMLButtonElement {
  const node = el('button', className, label);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

/** Opened by Ctrl+click or Enter, see main.ts. */
function fileLink(ref: FileRef): HTMLElement {
  const node = el('span', 'file-ref');
  node.tabIndex = 0;
  node.setAttribute('role', 'link');
  node.title = 'Ctrl+kliknięcie otwiera plik';
  node.dataset.path = ref.path;
  if (ref.line !== undefined) node.dataset.line = String(ref.line);
  if (ref.endLine !== undefined) node.dataset.endLine = String(ref.endLine);
  return node;
}

/** Plain text with its file references as links. */
function appendRefs(parent: HTMLElement, text: string, context: RefContext): void {
  let done = 0;
  for (const { start, end, ...ref } of findFileRefs(text, context)) {
    const link = fileLink(ref);
    link.textContent = text.slice(start, end);
    parent.append(text.slice(done, start), link);
    done = end;
  }
  parent.append(text.slice(done));
}

/** `linked` is false inside a link, which holds no further links. */
function appendInline(parent: HTMLElement, inlines: Inline[], linked = true): void {
  for (const inline of inlines) {
    if (inline.type === 'text') {
      if (linked) appendRefs(parent, inline.text, 'text');
      else parent.append(inline.text);
    } else if (inline.type === 'code') {
      const code = el('code');
      if (linked) appendRefs(code, inline.text, 'code');
      else code.textContent = inline.text;
      parent.append(code);
    } else if (inline.type === 'file') {
      const link = fileLink(inline.ref);
      appendInline(link, inline.children, false);
      parent.append(link);
    } else {
      const tag = { bold: 'strong', italic: 'em', strike: 's' } as const;
      const node = el(tag[inline.type]);
      appendInline(node, inline.children, linked);
      parent.append(node);
    }
  }
}

function renderList(block: Extract<Block, { type: 'list' }>): HTMLElement {
  const list = el(block.start === undefined ? 'ul' : 'ol');
  if (block.start !== undefined && block.start !== 1) list.setAttribute('start', String(block.start));
  block.items.forEach((item, i) => {
    const li = el('li');
    const checked = block.checked?.[i];
    if (checked !== undefined && checked !== null) {
      const box = el('input');
      box.type = 'checkbox';
      box.checked = checked;
      box.disabled = true;
      box.setAttribute('aria-label', checked ? 'Zrobione' : 'Do zrobienia');
      li.className = 'task';
      li.append(box);
    }
    appendInline(li, item);
    li.append(...(block.more?.[i] ?? []).map(renderBlock));
    list.append(li);
  });
  return list;
}

function renderTable({ align, header, rows }: Extract<Block, { type: 'table' }>): HTMLElement {
  const renderRow = (cells: Inline[][], tag: 'th' | 'td') => {
    const tr = el('tr');
    cells.forEach((cell, i) => {
      const node = el(tag, align[i] ? `align-${align[i]}` : undefined);
      if (tag === 'th') node.setAttribute('scope', 'col');
      appendInline(node, cell);
      tr.append(node);
    });
    return tr;
  };
  const head = el('thead');
  head.append(renderRow(header, 'th'));
  const body = el('tbody');
  body.append(...rows.map((cells) => renderRow(cells, 'td')));
  const table = el('table');
  table.append(head, body);
  // Scrolls by itself, also with the keyboard, so the chat does not scroll sideways.
  const wrapper = el('div', 'table');
  wrapper.tabIndex = 0;
  wrapper.setAttribute('role', 'region');
  wrapper.setAttribute('aria-label', 'Tabela');
  wrapper.append(table);
  return wrapper;
}

function renderBlock(block: Block): HTMLElement {
  switch (block.type) {
    case 'code': {
      const pre = el('pre');
      pre.tabIndex = 0;
      const code = el('code');
      appendRefs(code, block.text, 'pre');
      pre.append(code);
      return pre;
    }
    case 'list':
      return renderList(block);
    case 'table':
      return renderTable(block);
    case 'quote': {
      const quote = el('blockquote');
      quote.append(...block.blocks.map(renderBlock));
      return quote;
    }
    case 'rule':
      return el('hr');
    default: {
      const paragraph = el('p', block.type === 'heading' ? 'heading' : undefined);
      appendInline(paragraph, block.children);
      return paragraph;
    }
  }
}

export function renderMarkdown(target: HTMLElement, source: string): void {
  target.replaceChildren(...parseMarkdown(source).map(renderBlock));
}

export function renderSections(toolName: string, input: Record<string, unknown>): HTMLElement[] {
  return formatToolInput(toolName, input).map((section) => {
    const wrapper = el('div', 'section');
    const pre = el('pre', undefined, section.text);
    pre.tabIndex = 0;
    wrapper.append(el('div', 'label', section.label), pre);
    return wrapper;
  });
}
