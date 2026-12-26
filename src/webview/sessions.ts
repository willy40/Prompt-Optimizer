// The `/resume` card. Titles and prompts are untrusted: text nodes only.

import type { ConversationInfo, SessionsCard, WebviewMessage } from '../types';
import { filterConversations, relativeTime } from './format';
import { button, el } from './render';

const BUSY_HINT = 'Najpierw zatrzymaj bieżącą odpowiedź.';

export function createSessionsView(
  container: HTMLElement,
  post: (message: WebviewMessage) => void,
  leave: () => void,
): { show(card: SessionsCard | undefined): void; setLocked(locked: boolean): void } {
  let card: SessionsCard | undefined;
  let locked = false;
  let node: HTMLElement | undefined;
  const search = el('input');
  search.type = 'search';
  search.placeholder = 'Szukaj…';
  search.setAttribute('aria-label', 'Szukaj rozmowy');
  const status = el('div');
  const list = el('ul', 'sessions-list');
  const refresh = button('Odśwież', () => post({ type: 'sessions_refresh' }), 'secondary');
  const close = () => post({ type: 'sessions_close' });

  const rows = () => [...list.querySelectorAll<HTMLButtonElement>('button.session')];
  const usable = () => rows().filter((row) => row.getAttribute('aria-disabled') !== 'true');

  search.addEventListener('input', () => {
    post({ type: 'sessions_query', query: search.value });
    render();
  });

  function row(item: ConversationInfo): HTMLElement {
    const control = button('', () => {
      if (control.getAttribute('aria-disabled') !== 'true') post({ type: 'sessions_pick', id: item.id });
    }, 'session');
    control.dataset.id = item.id;
    const meta = [relativeTime(item.updatedAt, Date.now())];
    if (item.gitBranch) meta.push(item.gitBranch);
    if (item.current) meta.push('bieżąca');
    control.append(el('span', 'session-title', item.title), el('span', 'muted', meta.join(' · ')));
    if (item.current || locked || card?.busy) control.setAttribute('aria-disabled', 'true');
    if (item.current) control.setAttribute('aria-current', 'true');
    const entry = el('li');
    entry.append(control);
    return entry;
  }

  function render(): void {
    if (!card || !node) return;
    const { items, busy, error } = card;
    node.setAttribute('aria-busy', String(busy));
    refresh.disabled = busy;
    const shown = filterConversations(items ?? [], search.value);

    const lines: HTMLElement[] = [];
    if (locked) lines.push(el('div', 'note', BUSY_HINT));
    if (error && !(locked && error === BUSY_HINT)) lines.push(el('div', 'error text', error));
    if (busy) lines.push(el('div', 'muted', 'Wczytuję…'));
    else if (items && !items.length) lines.push(el('div', 'muted', 'Brak wcześniejszych rozmów w tym folderze.'));
    else if (items && !shown.length) lines.push(el('div', 'muted', 'Brak pasujących rozmów.'));
    status.replaceChildren(...lines);

    const active = document.activeElement;
    const focused = list.contains(active) ? (active as HTMLElement).dataset.id : undefined;
    const scrolled = list.scrollTop;
    list.replaceChildren(...shown.map(row));
    list.scrollTop = scrolled;
    if (focused !== undefined) rows().find((control) => control.dataset.id === focused)?.focus();
  }

  function create(): HTMLElement {
    const created = el('div', 'card sessions');
    created.setAttribute('role', 'group');
    created.setAttribute('aria-label', 'Wznów rozmowę');
    const header = el('div', 'card-header');
    const tools = el('div', 'card-tools');
    tools.append(refresh, button('Zamknij', close, 'secondary'));
    header.append(el('div', 'title', 'Wznów rozmowę'), tools);
    created.append(header, search, status, list);
    created.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      if (event.isComposing) return;
      if (event.key === 'Enter' && event.target === search) {
        event.preventDefault();
        usable()[0]?.click();
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      const all = rows();
      const index = all.indexOf(document.activeElement as HTMLButtonElement);
      const next = index + (event.key === 'ArrowDown' ? 1 : -1);
      if (next < 0) search.focus();
      else all[Math.min(next, all.length - 1)]?.focus();
    });
    return created;
  }

  return {
    show(next) {
      card = next;
      if (!next) {
        const hadFocus = node?.contains(document.activeElement);
        node?.remove();
        node = undefined;
        if (hadFocus) leave();
        return;
      }
      const fresh = !node;
      if (!node) {
        node = create();
        container.append(node);
      }
      if (fresh || next.focus) search.value = next.query;
      render();
      if (next.focus) {
        node.scrollIntoView({ block: 'nearest' });
        search.focus();
      }
    },
    setLocked(next) {
      if (locked === next) return;
      locked = next;
      render();
    },
  };
}
