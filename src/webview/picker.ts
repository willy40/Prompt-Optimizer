// The suggestion list of `@` mentions and `/` commands. File names and command texts are
// untrusted: text nodes only.

import type { SlashCommandInfo, WebviewMessage } from '../types';
import { commandAt, insertCommand, keepSelection, mergeCommands, rankCommands, sendsAsTyped, type CommandMatch, type CommandToken } from './commands';
import { insertMention, mentionAt, pickerKey, type MentionToken } from './mention';
import { el } from './render';

export interface Picker {
  /** True when the key was used by the list. */
  keydown(event: KeyboardEvent): boolean;
  /** Files for the `file_search` with this id. */
  results(id: number, files: string[]): void;
  /** Claude's commands; replaces the earlier list, also while the popup is open. */
  commands(list: SlashCommandInfo[]): void;
  /** Also forgets an Escape, because the message is gone or replaced. */
  close(): void;
}

type Token = ({ kind: 'file' } & MentionToken) | ({ kind: 'command' } & CommandToken);

export function createPicker(
  input: HTMLTextAreaElement,
  box: HTMLElement,
  post: (message: WebviewMessage) => void,
  changed: () => void,
): Picker {
  const list = el('ul');
  list.id = 'mention-list';
  list.setAttribute('role', 'listbox');
  const empty = el('div', 'mention-empty', 'Brak plików');
  empty.setAttribute('role', 'status');
  box.append(list, empty);
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', list.id);

  let token: Token | undefined;
  /** Token start closed with Escape; it stays closed until the caret leaves that token. */
  let dismissed: number | undefined;
  let files: string[] = [];
  let commands = mergeCommands([]);
  let matches: CommandMatch[] = [];
  let selected = 0;
  /** The user went to another row with the arrows. */
  let moved = false;
  let pending = false;
  // Never repeats, so an answer to a closed list cannot match.
  let request = 0;

  const items = (): unknown[] => (token?.kind === 'command' ? matches : files);

  function select(index: number): void {
    selected = index;
    [...list.children].forEach((option, i) => option.setAttribute('aria-selected', String(i === index)));
    const option = list.children[index];
    if (!option) return input.removeAttribute('aria-activedescendant');
    input.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest' });
  }

  function option(index: number, title: string, ...parts: HTMLElement[]): HTMLElement {
    const node = el('li');
    node.id = `mention-${index}`;
    node.setAttribute('role', 'option');
    node.title = title;
    node.append(...parts);
    node.addEventListener('click', () => insert(index));
    return node;
  }

  function fileOption(path: string, i: number): HTMLElement {
    const slash = path.lastIndexOf('/');
    const parts = [el('span', 'mention-name', path.slice(slash + 1))];
    if (slash > 0) parts.push(el('span', 'mention-folder', path.slice(0, slash)));
    return option(i, path, ...parts);
  }

  function commandOption({ command, alias }: CommandMatch, i: number): HTMLElement {
    const { name, argumentHint, description } = command;
    const parts = [el('span', 'command-name', `/${name}`)];
    if (alias) parts.push(el('span', 'command-alias', `/${alias}`));
    if (argumentHint) parts.push(el('span', 'command-hint', argumentHint));
    parts.push(el('span', 'command-description', description));
    return option(i, description, ...parts);
  }

  function render(index: number): void {
    const isCommand = token?.kind === 'command';
    list.setAttribute('aria-label', isCommand ? 'Polecenia' : 'Pliki');
    list.replaceChildren(...(isCommand ? matches.map(commandOption) : files.map(fileOption)));
    empty.hidden = isCommand || pending || files.length > 0;
    box.hidden = !items().length && (isCommand || pending);
    select(index);
  }

  function hide(): void {
    token = undefined;
    files = [];
    matches = [];
    pending = false;
    moved = false;
    box.hidden = true;
    list.replaceChildren();
    input.removeAttribute('aria-activedescendant');
  }

  function insert(index: number): void {
    if (!token) return;
    let next: { text: string; caret: number };
    if (token.kind === 'command') {
      const match = matches[index];
      if (!match) return;
      next = insertCommand(input.value, token, match.command.name);
    } else {
      const path = files[index];
      if (path === undefined) return;
      next = insertMention(input.value, token, path);
    }
    hide();
    input.value = next.text;
    input.focus();
    input.setSelectionRange(next.caret, next.caret);
    changed();
  }

  function current(): Token | undefined {
    if (input.selectionStart !== input.selectionEnd) return undefined;
    const command = commandAt(input.value, input.selectionStart);
    if (command) return { kind: 'command', ...command };
    const mention = mentionAt(input.value, input.selectionStart);
    return mention && { kind: 'file', ...mention };
  }

  const same = (a: Token, b: Token | undefined) =>
    a.kind === b?.kind &&
    a.start === b.start &&
    a.query === b.query &&
    (a.kind !== 'command' || a.typed === (b as CommandToken).typed);

  input.addEventListener('input', () => {
    const next = current();
    if (!next) {
      dismissed = undefined;
      return hide();
    }
    if (next.start === dismissed) return;
    dismissed = undefined;
    const fresh = token?.kind !== next.kind || token.start !== next.start;
    if (fresh) hide();
    const unchanged = !fresh && same(next, token);
    token = next;
    if (unchanged) return;
    if (next.kind === 'command') {
      if (fresh) post({ type: 'commands_request' });
      moved = false;
      matches = rankCommands(commands, next.query);
      render(0);
      box.scrollTop = 0;
    } else {
      pending = true;
      post({ type: 'file_search', id: ++request, query: next.query, fresh });
    }
  });

  // Moving the caret never opens the list, it only closes it.
  document.addEventListener('selectionchange', () => {
    if (token && !same(token, current())) hide();
  });
  input.addEventListener('blur', hide);
  // Keeps the focus, and so the list, while clicking in it.
  box.addEventListener('mousedown', (event) => event.preventDefault());

  return {
    keydown(event) {
      if (!token) return false;
      const action = pickerKey(event, { items: items(), pending });
      if (action === 'pass') return false;
      if (action === 'insert' && event.key === 'Enter' && token.kind === 'command' && sendsAsTyped(commands, token, moved)) {
        hide();
        return false;
      }
      // An empty command list is not shown, so there is nothing for Escape to close.
      if (action === 'close' && token.kind === 'command' && !matches.length) return false;
      event.preventDefault();
      event.stopPropagation();
      const count = items().length;
      if (action === 'up' || action === 'down') {
        moved = true;
        select((selected + (action === 'up' ? count - 1 : 1)) % count);
      } else if (action === 'insert') insert(selected);
      else if (action === 'close') {
        dismissed = token.start;
        hide();
      }
      return true;
    },
    results(id, found) {
      if (token?.kind !== 'file' || id !== request) return;
      files = found;
      pending = false;
      render(0);
    },
    commands(found) {
      commands = mergeCommands(found);
      if (token?.kind !== 'command') return;
      const name = matches[selected]?.command.name;
      matches = rankCommands(commands, token.query);
      render(keepSelection(matches, name));
    },
    close() {
      dismissed = undefined;
      hide();
    },
  };
}
