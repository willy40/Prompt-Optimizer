// The card of `AskUserQuestion` and the record it leaves in the chat. Claude's text only goes through textContent.

import { MAX_ANSWER_LENGTH } from '../shared/questions';
import type { Question, QuestionAnswer, QuestionRecord, WebviewMessage } from '../types';
import { revealHidden } from './format';
import { button, el } from './render';

const chip = (header: string) => el('span', 'chip', revealHidden(header));

interface Group {
  node: HTMLElement;
  read(): QuestionAnswer;
}

function questionGroup(name: string, question: Question, initial: QuestionAnswer | undefined, changed: () => void): Group {
  const node = el('div', 'question-group');
  node.setAttribute('role', question.multiSelect ? 'group' : 'radiogroup');
  const title = el('div', 'question-text', revealHidden(question.question));
  title.id = `${name}-title`;
  node.setAttribute('aria-labelledby', title.id);
  if (question.header) node.append(chip(question.header));
  node.append(title);

  const choice = (label: string, checked: boolean, description?: string) => {
    const row = el('label', 'option');
    const box = el('input');
    box.type = question.multiSelect ? 'checkbox' : 'radio';
    box.name = name;
    box.checked = checked;
    box.addEventListener('change', changed);
    const text = el('span', 'option-body');
    text.append(el('span', 'option-label', revealHidden(label)));
    if (description) text.append(el('span', 'option-description', revealHidden(description)));
    row.append(box, text);
    node.append(row);
    return box;
  };

  // One per question, below the options. It changes on focus and on selection, never on blur: a press
  // on another option blurs first, and a preview closing then would move that option from the pointer.
  const view = el('pre', 'preview');
  view.tabIndex = 0;
  const show = (preview?: string) => {
    view.hidden = !preview;
    view.textContent = revealHidden(preview ?? '');
  };
  const boxes = question.options.map(({ label, description, preview }) => {
    const box = choice(label, initial?.selected.includes(label) ?? false, description);
    box.addEventListener('focus', () => show(preview));
    box.addEventListener('change', () => show(preview));
    return { label, box };
  });
  show(question.options.find(({ label }) => initial?.selected.includes(label))?.preview);
  const other = choice('Inna odpowiedź', initial?.other ?? false);
  const field = el('input', 'other-text');
  field.type = 'text';
  field.maxLength = MAX_ANSWER_LENGTH;
  field.value = initial?.text ?? '';
  field.placeholder = 'Wpisz własną odpowiedź';
  field.setAttribute('aria-label', 'Inna odpowiedź: treść');
  other.addEventListener('focus', () => show());
  field.addEventListener('focus', () => show());
  field.addEventListener('input', () => {
    if (field.value) other.checked = true;
    changed();
  });
  node.append(field, view);

  return {
    node,
    read: () => ({
      selected: boxes.filter(({ box }) => box.checked).map(({ label }) => label),
      other: other.checked,
      text: field.value,
    }),
  };
}

const answered = ({ selected, other, text }: QuestionAnswer) =>
  other ? text.trim() !== '' : selected.length > 0;

export function questionCard(
  id: string,
  questions: Question[],
  draft: QuestionAnswer[] | undefined,
  post: (message: WebviewMessage) => void,
): HTMLElement {
  const card = el('div', 'card question');
  card.setAttribute('role', 'group');
  const heading = questions.length > 1 ? 'Pytania od Claude' : 'Pytanie od Claude';
  card.setAttribute('aria-label', heading);

  const read = () => groups.map((group) => group.read());
  const complete = () => read().every(answered);
  const lock = () => {
    for (const node of card.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')) node.disabled = true;
  };
  const submit = () => {
    if (send.disabled || !complete()) return;
    post({ type: 'question_answer', id, answers: read() });
    lock();
  };
  const changed = () => {
    send.disabled = !complete();
    post({ type: 'question_draft', id, answers: read() });
  };
  const groups = questions.map((question, i) => questionGroup(`${id}-${i}`, question, draft?.[i], changed));

  const list = el('div', 'question-list');
  list.append(...groups.map((group) => group.node));
  list.addEventListener('keydown', (event) => {
    const field = event.target instanceof HTMLInputElement && event.target.type === 'text';
    if (!field || event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    submit();
  });

  const send = button('Wyślij odpowiedź', submit);
  send.disabled = !complete();
  const skip = button('Pomiń', () => {
    post({ type: 'question_skip', id });
    lock();
  }, 'secondary');
  const actions = el('div', 'actions');
  actions.append(send, skip);
  card.append(el('div', 'title', heading), list, actions);
  return card;
}

/** What stays in the chat once a question has ended. */
export function questionRecordNode({ status, items }: QuestionRecord): HTMLElement {
  const node = el('div', 'question-record');
  if (status !== 'answered') {
    const several = items.length > 1;
    const label =
      status === 'skipped'
        ? several ? 'Pominięto pytania' : 'Pominięto pytanie'
        : several ? 'Pytania bez odpowiedzi' : 'Pytanie bez odpowiedzi';
    node.append(el('div', 'note', label));
  }
  for (const { header, question, answer } of items) {
    const item = el('div', 'record-item');
    if (header) item.append(chip(header));
    item.append(el('div', 'text muted', revealHidden(question)));
    if (status === 'answered') {
      item.append(el('div', 'text record-answer', answer === undefined ? 'Odpowiedź niedostępna' : revealHidden(answer)));
    }
    node.append(item);
  }
  return node;
}
