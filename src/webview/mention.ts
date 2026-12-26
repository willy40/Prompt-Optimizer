// The `@` picker's logic, without DOM.

import { formatMention, MENTION_OPENERS } from '../shared/mentions';

export interface MentionToken {
  /** Position of the `@`. */
  start: number;
  /** End of the text a chosen file replaces. */
  end: number;
  query: string;
}

const boundary = (char: string | undefined) => char === undefined || /\s/.test(char) || MENTION_OPENERS.includes(char);

/** The mention being typed at the caret, if any. `user@host` is not one. */
export function mentionAt(text: string, caret: number): MentionToken | undefined {
  const line = text.lastIndexOf('\n', caret - 1) + 1;
  for (let start = caret - 1; start >= line; start--) {
    if (text[start] !== '@' || !boundary(text[start - 1])) continue;
    const typed = text.slice(start + 1, caret);
    if (typed.startsWith('"')) {
      const query = typed.slice(1);
      if (query.includes('"')) return undefined;
      const rest = /^[^"\n]*"/.exec(text.slice(caret));
      return { start, end: caret + (rest?.[0].length ?? 0), query };
    }
    if (/[\s"]/.test(typed)) continue;
    // With nothing typed yet, a word right after the caret is left alone.
    const rest = typed ? (/^[^\s"'`)\]}>]*/.exec(text.slice(caret))?.[0] ?? '') : '';
    return { start, end: caret + rest.length, query: typed };
  }
  return undefined;
}

/** The text with the file in place of the token, and where the caret goes. */
export function insertMention(text: string, token: MentionToken, path: string): { text: string; caret: number } {
  const mention = `${formatMention(path)} `;
  const after = text.slice(token.end).replace(/^ /, '');
  return { text: text.slice(0, token.start) + mention + after, caret: token.start + mention.length };
}

export interface PickerState {
  /** The rows: files or commands. */
  items: unknown[];
  /** An answer to the latest query is still on its way. */
  pending: boolean;
}

export interface Key {
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

export type PickerAction = 'up' | 'down' | 'insert' | 'close' | 'wait' | 'pass';

/** What a key does while the list is open; `pass` leaves it to the input. */
export function pickerKey(event: Key, { items, pending }: PickerState): PickerAction {
  // keyCode 229 covers the keys that belong to an IME composition.
  if (event.isComposing || event.keyCode === 229) return 'pass';
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return 'pass';
  switch (event.key) {
    case 'Escape':
      return 'close';
    case 'ArrowUp':
      return items.length ? 'up' : 'pass';
    case 'ArrowDown':
      return items.length ? 'down' : 'pass';
    case 'Enter':
    case 'Tab':
      if (items.length) return 'insert';
      // Sending must not overtake the first answer.
      return pending && event.key === 'Enter' ? 'wait' : 'pass';
    default:
      return 'pass';
  }
}
