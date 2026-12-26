import { MAX_ANSWER_LENGTH } from '../shared/questions';
import type { Question, QuestionAnswer } from '../types';

/**
 * The answer text of each question, or undefined unless every question has a valid answer: only its
 * labels or a free text of limited length, exactly one of them unless several are allowed.
 */
export function composeAnswers(questions: Question[], answers: QuestionAnswer[]): string[] | undefined {
  if (answers.length !== questions.length) return undefined;
  const texts: string[] = [];
  for (const [i, { options, multiSelect }] of questions.entries()) {
    const { selected, other, text } = answers[i]!;
    const labels = options.map((option) => option.label);
    if (new Set(selected).size !== selected.length || !selected.every((label) => labels.includes(label))) return undefined;
    // In the order Claude listed them, not in the order of the clicks.
    const chosen = labels.filter((label) => selected.includes(label));
    if (other) {
      if (!text.trim() || text.length > MAX_ANSWER_LENGTH) return undefined;
      chosen.push(text.trim());
    }
    if (!chosen.length || (!multiSelect && chosen.length !== 1)) return undefined;
    texts.push(chosen.join(', '));
  }
  return texts;
}
