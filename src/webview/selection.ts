// Which selected text of the log can be saved, and the keys that select and copy, without DOM.

import type { Key } from './mention';

/** Ctrl (Cmd on macOS) with A or C and no other modifier; CapsLock makes the letter a capital. */
export function clipboardKey(event: Key, isMac: boolean): 'select_all' | 'copy' | undefined {
  // keyCode 229 covers the keys that belong to an IME composition.
  if (event.isComposing || event.keyCode === 229) return undefined;
  const [modifier, other] = isMac ? [event.metaKey, event.ctrlKey] : [event.ctrlKey, event.metaKey];
  if (!modifier || other || event.altKey || event.shiftKey) return undefined;
  const key = event.key.toLowerCase();
  return key === 'a' ? 'select_all' : key === 'c' ? 'copy' : undefined;
}

export interface SelectedRange<N> {
  /** In document order, whichever way the text was selected. */
  start: N;
  end: N;
  text: string;
}

/** The selected text, when all of it is inside one answer. */
export function answerSelection<N, A>(
  range: SelectedRange<N> | undefined,
  answerOf: (node: N) => A | null,
  /** Whether nothing is selected behind the answer: a triple click ends at the start of the next element. */
  endsWith: (answer: A) => boolean,
): string | undefined {
  if (!range?.text.trim()) return undefined;
  const answer = answerOf(range.start);
  if (!answer) return undefined;
  return answerOf(range.end) === answer || endsWith(answer) ? range.text : undefined;
}
