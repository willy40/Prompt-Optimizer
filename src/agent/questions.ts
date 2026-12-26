// The `AskUserQuestion` tool: its input, which is untrusted model output, and its result.

import type { Question, QuestionOption, QuestionRecord } from '../types';

export const QUESTION_TOOL = 'AskUserQuestion';

/** Read by Claude. The first one also marks a skipped question in a stored transcript. */
export const SKIPPED_QUESTION =
  'Użytkownik pominął pytanie. Kontynuuj bez odpowiedzi albo zapytaj o to zwykłym tekstem.';
export const CANCELLED_QUESTION = 'Pytanie zostało anulowane bez odpowiedzi.';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max;

const isList = (value: unknown, min: number, max: number): value is unknown[] =>
  Array.isArray(value) && value.length >= min && value.length <= max;

const unique = (values: string[]) => new Set(values).size === values.length;

function parseOption(value: unknown): QuestionOption | undefined {
  if (!isRecord(value)) return undefined;
  const { label, description, preview } = value;
  if (!isText(label, 1000) || !label.trim() || !isText(description, 4000)) return undefined;
  if (preview !== undefined && !isText(preview, 20_000)) return undefined;
  return { label, description, ...(preview ? { preview } : {}) };
}

function parseQuestion(value: unknown): Question | undefined {
  if (!isRecord(value)) return undefined;
  const { question, header, options, multiSelect = false } = value;
  if (!isText(question, 4000) || !question.trim() || !isText(header, 200)) return undefined;
  if (typeof multiSelect !== 'boolean' || !isList(options, 2, 4)) return undefined;
  const parsed = options.map(parseOption).filter((option) => option !== undefined);
  if (parsed.length !== options.length || !unique(parsed.map((option) => option.label))) return undefined;
  return { question, header, options: parsed, multiSelect };
}

/** A clean copy of well-formed input, otherwise undefined. Answers are keyed by question text, so it is unique. */
export function parseQuestions(input: unknown): Question[] | undefined {
  if (!isRecord(input) || !isList(input.questions, 1, 4)) return undefined;
  const parsed = input.questions.map(parseQuestion).filter((question) => question !== undefined);
  if (parsed.length !== input.questions.length || !unique(parsed.map((item) => item.question))) return undefined;
  return parsed;
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((block) => (isRecord(block) && typeof block.text === 'string' ? block.text : '')).join('');
}

/**
 * The CLI writes `... "question"="answer", "question"="answer". ...`. A stored transcript keeps only
 * this sentence, so the answers are cut out between the known question texts.
 */
function answersFromText(text: string, questions: Question[]): (string | undefined)[] {
  const starts = questions.map(({ question }) => text.indexOf(`"${question}"="`));
  return questions.map(({ question }, i) => {
    const start = starts[i]!;
    if (start < 0) return undefined;
    const from = start + question.length + 4;
    const later = starts.filter((other) => other > start);
    const end = later.length ? text.lastIndexOf('", ', Math.min(...later)) : text.lastIndexOf('". ');
    return end < from ? undefined : text.slice(from, end);
  });
}

/** What the chat shows for the result of a question. `structured` is the SDK's `tool_use_result`. */
export function questionRecord(
  questions: Question[],
  result?: { content?: unknown; isError: boolean; structured?: unknown },
): QuestionRecord {
  const items = questions.map(({ header, question }) => ({ header, question }));
  if (!result) return { status: 'unanswered', items };
  const text = contentText(result.content);
  if (result.isError) return { status: text.includes(SKIPPED_QUESTION) ? 'skipped' : 'unanswered', items };

  const given = isRecord(result.structured) && isRecord(result.structured.answers) ? result.structured.answers : {};
  const read = answersFromText(text, questions);
  return {
    status: 'answered',
    items: items.map((item, i) => {
      const value = Object.hasOwn(given, item.question) ? given[item.question] : undefined;
      const answer = typeof value === 'string' ? value : read[i];
      return answer === undefined ? item : { ...item, answer };
    }),
  };
}
