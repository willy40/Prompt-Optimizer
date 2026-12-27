// Arrow-key history of the chat input, without DOM.

import type { Key } from './mention';

export const MAX_HISTORY = 200;

export type Direction = 'up' | 'down';

/** The arrow of a history step; with a modifier or during IME composition the key is not ours. */
export function historyKey(event: Key): Direction | undefined {
  if (event.isComposing || event.keyCode === 229) return undefined;
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return undefined;
  return event.key === 'ArrowUp' ? 'up' : event.key === 'ArrowDown' ? 'down' : undefined;
}

/** `stay` swallows the key, so that the caret does not move; absent leaves it to the input. */
export type HistoryStep = { text: string; caret: number } | 'stay' | undefined;

export class InputHistory {
  private entries: string[] = [];
  /** The entry shown in the input, while browsing. */
  private index: number | undefined;
  /** The unsent text from before browsing. */
  private draft = '';

  add(entry: string): void {
    if (!entry || entry === this.entries.at(-1)) return;
    this.entries.push(entry);
    if (this.entries.length <= MAX_HISTORY) return;
    this.entries.shift();
    if (this.index !== undefined) this.index = this.index ? this.index - 1 : undefined;
  }

  clear(): void {
    this.entries = [];
    this.reset();
  }

  /** The input was edited, sent or replaced. */
  reset(): void {
    this.index = undefined;
    this.draft = '';
  }

  move(direction: Direction, value: string, start: number, end: number): HistoryStep {
    if (start !== end) return undefined;
    // An edited entry is ordinary text again.
    if (this.index !== undefined && value !== this.entries[this.index]) this.reset();
    const atEdge = start === 0 || (this.index !== undefined && start === value.length);
    if (direction === 'up') {
      if (!atEdge && value !== '') return undefined;
      if (this.index === 0) return 'stay';
      if (this.index === undefined) {
        if (!this.entries.length) return undefined;
        this.draft = value;
        this.index = this.entries.length;
      }
      const text = this.entries[--this.index]!;
      return { text, caret: 0 };
    }
    if (this.index === undefined || !atEdge) return undefined;
    let text = this.entries[++this.index];
    if (text === undefined) {
      text = this.draft;
      this.reset();
    }
    return { text, caret: text.length };
  }
}
