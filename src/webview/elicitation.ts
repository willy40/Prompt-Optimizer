// The form and URL cards of an MCP server. The server's text only goes through textContent.

import { checkField, MAX_VALUE_LENGTH } from '../shared/elicitation';
import type { Elicitation, ElicitationDraft, ElicitationField, WebviewMessage } from '../types';
import { revealHidden } from './format';
import { button, el } from './render';

type Post = (message: WebviewMessage) => void;
type Raw = ElicitationDraft[string] | undefined;

interface Control {
  node: HTMLElement;
  /** Undefined for a field the user has not set. */
  read(): Raw;
  invalid(error: string): void;
  focus(): void;
}

const HINTS = {
  email: 'nazwa@example.com',
  uri: 'https://example.com',
  date: 'RRRR-MM-DD',
  'date-time': '2026-01-31T14:30:00+01:00',
};

const asText = (value: ElicitationField['default']): Raw => (typeof value === 'number' ? String(value) : value);

function fieldControl(id: string, field: ElicitationField, initial: Raw, changed: () => void): Control {
  const node = el('div', 'question-group field');
  const title = el('div', 'question-text', revealHidden(field.title) + (field.required ? ' *' : ''));
  title.id = `${id}-title`;
  const error = el('div', 'field-error');
  error.id = `${id}-error`;
  const description = field.description ? el('div', 'option-description', revealHidden(field.description)) : undefined;
  if (description) description.id = `${id}-description`;
  const describedBy = [description?.id, error.id].filter(Boolean).join(' ');
  node.append(title, ...(description ? [description] : []));

  const inputs: HTMLInputElement[] = [];
  const option = (label: string, checked: boolean) => {
    const row = el('label', 'option');
    const box = el('input');
    box.type = field.kind === 'choice' ? 'radio' : 'checkbox';
    box.name = id;
    box.checked = checked;
    const text = el('span', 'option-body');
    text.append(el('span', 'option-label', label));
    row.append(box, text);
    node.append(row);
    inputs.push(box);
    return box;
  };

  let read: () => Raw;
  if (field.kind === 'multi' || field.kind === 'choice') {
    node.setAttribute('role', field.kind === 'choice' ? 'radiogroup' : 'group');
    node.setAttribute('aria-labelledby', title.id);
    node.setAttribute('aria-describedby', describedBy);
    const chosen = Array.isArray(initial) ? initial : typeof initial === 'string' ? [initial] : [];
    const boxes = (field.options ?? []).map(({ value, label }) => ({
      value,
      box: option(revealHidden(label), chosen.includes(value)),
    }));
    // A radio cannot be unchecked, so this takes an optional choice back.
    if (field.kind === 'choice' && !field.required) boxes.push({ value: '', box: option('Brak wyboru', initial === '') });
    read = () => {
      const values = boxes.filter(({ box }) => box.checked).map(({ value }) => value);
      return field.kind === 'multi' ? values : values[0];
    };
  } else if (field.kind === 'boolean') {
    const box = option('Tak', initial === true);
    box.setAttribute('aria-label', revealHidden(field.title));
    box.setAttribute('aria-describedby', describedBy);
    let set = typeof initial === 'boolean';
    box.addEventListener('input', () => (set = true));
    read = () => (set ? box.checked : undefined);
  } else {
    const input = el('input', 'other-text');
    // Always text: a number or date input hides what it cannot read, which would then be left out.
    input.type = 'text';
    input.maxLength = MAX_VALUE_LENGTH;
    input.value = typeof initial === 'string' ? initial : '';
    input.autocomplete = 'off';
    input.spellcheck = false;
    if (field.kind !== 'string') input.inputMode = field.kind === 'integer' ? 'numeric' : 'decimal';
    if (field.format) input.placeholder = HINTS[field.format];
    input.setAttribute('aria-labelledby', title.id);
    input.setAttribute('aria-describedby', describedBy);
    if (field.required) input.setAttribute('aria-required', 'true');
    node.append(input);
    inputs.push(input);
    read = () => input.value;
  }

  const invalid = (text: string) => {
    error.textContent = text;
    node.classList.toggle('invalid', text !== '');
    for (const input of inputs) input.setAttribute('aria-invalid', String(text !== ''));
  };
  for (const input of inputs) {
    input.addEventListener('input', () => {
      invalid('');
      changed();
    });
  }
  node.append(error);
  return { node, read, invalid, focus: () => inputs[0]?.focus() };
}

function urlBody(request: Extract<Elicitation, { mode: 'url' }>): HTMLElement[] {
  const url = el('div', 'link-url');
  url.tabIndex = 0;
  url.setAttribute('aria-label', 'Adres strony');
  const { link } = request;
  if (!link) {
    url.textContent = revealHidden(request.url);
    const refusal = 'Tego adresu nie można otworzyć: dozwolone są tylko https (oraz http na localhost) bez danych logowania.';
    return [url, el('div', 'text warning', refusal)];
  }
  url.append(link.scheme, el('strong', 'link-host', link.host), link.rest);
  const nodes = [url];
  if (link.punycode) {
    nodes.push(el('div', 'text warning', 'Uwaga: nazwa hosta to punycode i może udawać inną stronę.'));
  }
  nodes.push(el('div', 'text muted', 'Strona należy do serwera MCP, nie do Claude. Sprawdź adres przed otwarciem.'));
  return nodes;
}

export function elicitationCard(
  request: Elicitation,
  draft: ElicitationDraft | undefined,
  failure: string | undefined,
  post: Post,
): HTMLElement {
  const { id } = request;
  const card = el('div', 'card question elicitation');
  card.setAttribute('role', 'group');
  const asks = request.mode === 'url' ? 'prosi o otwarcie strony' : 'prosi o dane';
  const heading = `Serwer MCP „${revealHidden(request.server)}” ${asks}`;
  card.setAttribute('aria-label', heading);
  card.append(el('div', 'title', heading));

  const list = el('div', 'question-list');
  if (request.displayName && request.displayName !== request.server) {
    list.append(el('span', 'chip', revealHidden(request.displayName)));
  }
  if (request.title) list.append(el('div', 'text', revealHidden(request.title)));
  if (request.description) list.append(el('div', 'text muted', revealHidden(request.description)));
  list.append(el('div', 'text', revealHidden(request.message)));

  const lock = () => {
    for (const node of card.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')) node.disabled = true;
  };
  const actions = el('div', 'actions');
  const decline = button('Odrzuć', () => {
    post({ type: 'elicitation_decline', id });
    lock();
  }, 'secondary');

  if (request.mode === 'url') {
    list.append(...urlBody(request));
    if (request.link) {
      actions.append(
        button('Otwórz w przeglądarce', () => {
          post({ type: 'elicitation_open', id });
          lock();
        }),
      );
    }
  } else if (!request.fields) {
    const unsupported = 'Nie potrafię wyświetlić tego formularza (nieobsługiwany schemat). Możesz go tylko odrzucić.';
    list.append(el('div', 'text warning', unsupported));
  } else {
    const controls = request.fields.map((field, i) => {
      // A draft holds every field the user has set; the others still show their default.
      const stored = draft && Object.hasOwn(draft, field.name) ? draft[field.name] : undefined;
      const changed = () => post({ type: 'elicitation_draft', id, values: read() });
      return [field, fieldControl(`${id}-${i}`, field, stored ?? asText(field.default), changed)] as const;
    });
    const read = (): ElicitationDraft =>
      Object.fromEntries(
        controls.flatMap(([field, control]) => {
          const value = control.read();
          return value === undefined ? [] : [[field.name, value] as const];
        }),
      );
    list.append(...controls.map(([, control]) => control.node));
    if (request.fields.some((field) => field.required)) list.append(el('div', 'note', '* pole wymagane'));

    /** Marks the invalid fields and returns the first of them. */
    const validate = () => {
      let first: Control | undefined;
      for (const [field, control] of controls) {
        const { error } = checkField(field, control.read());
        control.invalid(error ?? '');
        if (error) first ??= control;
      }
      return first;
    };
    const send = button('Wyślij', () => {
      const first = validate();
      if (first) return first.focus();
      post({ type: 'elicitation_submit', id, values: read() });
      lock();
    });
    list.addEventListener('keydown', (event) => {
      const field = event.target instanceof HTMLInputElement && event.target.type === 'text';
      if (!field || event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      send.click();
    });
    actions.append(send);
    if (failure) validate();
  }

  actions.append(decline);
  card.append(list);
  if (failure) {
    const alert = el('div', 'text warning', failure);
    alert.setAttribute('role', 'alert');
    card.append(alert);
  }
  card.append(actions);
  return card;
}
