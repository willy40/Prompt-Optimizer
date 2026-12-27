// Which selected text of the log can be saved, without DOM.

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
