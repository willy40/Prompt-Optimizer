// The `/mcp` card. Server names and error texts are untrusted: text nodes only.

import type { McpCard, McpServer, McpStatus, WebviewMessage } from '../types';
import { serverDetails } from './format';
import { button, el } from './render';

const STATUS: Record<McpStatus, string> = {
  connected: 'połączony',
  pending: 'łączy się',
  disabled: 'wyłączony',
  'needs-auth': 'wymaga logowania',
  failed: 'błąd',
};

export function createMcpView(
  container: HTMLElement,
  post: (message: WebviewMessage) => void,
  leave: () => void,
): { show(card: McpCard | undefined): void } {
  let node: HTMLElement | undefined;
  let shown = '';
  /** Button to focus again after a re-render; disabled buttons drop the focus. */
  let focused: string | undefined;

  const close = () => post({ type: 'mcp_close' });

  function action(key: string, label: string, busy: boolean, onClick: () => void): HTMLButtonElement {
    const control = button(label, onClick, 'secondary');
    control.dataset.key = key;
    control.disabled = busy;
    return control;
  }

  function row(server: NonNullable<McpCard['servers']>[number], busy: boolean): HTMLElement {
    const { name, status, error, actionError } = server;
    const item = el('li', 'mcp-server');
    const badge = el('span', 'mcp-status', STATUS[status] ?? status);
    badge.dataset.status = status;
    item.append(el('span', 'mcp-name', name), badge);
    const details = serverDetails(server);
    if (details) item.append(el('div', 'muted', details));
    if (error) item.append(el('div', 'error text', error));
    if (status === 'needs-auth') {
      item.append(
        el(
          'div',
          'muted',
          'Zaloguj się: uruchom „claude” w terminalu VS Code, wpisz tam /mcp, a potem kliknij „Połącz ponownie”.',
        ),
      );
    }
    if (actionError) {
      const message = el('div', 'error text', actionError);
      message.setAttribute('role', 'alert');
      item.append(message);
    }
    const actions = el('div', 'actions');
    const enabled = status === 'disabled';
    const toggle = action(`toggle:${name}`, enabled ? 'Włącz' : 'Wyłącz', busy, () =>
      post({ type: 'mcp_toggle', name, enabled }),
    );
    toggle.setAttribute('aria-label', `${toggle.textContent} serwer ${name}`);
    actions.append(toggle);
    if (status === 'failed' || status === 'needs-auth') {
      const retry = action(`reconnect:${name}`, 'Połącz ponownie', busy, () => post({ type: 'mcp_reconnect', name }));
      retry.setAttribute('aria-label', `Połącz ponownie serwer ${name}`);
      actions.append(retry);
    }
    item.append(actions);
    return item;
  }

  function render({ servers, busy, error }: McpCard): HTMLElement {
    const card = el('div', 'card');
    card.setAttribute('role', 'group');
    card.setAttribute('aria-label', 'Serwery MCP');
    card.setAttribute('aria-busy', String(busy));
    const header = el('div', 'card-header');
    const tools = el('div', 'card-tools');
    tools.append(
      action('refresh', 'Odśwież', busy, () => post({ type: 'mcp_refresh' })),
      action('close', 'Zamknij', false, close),
    );
    header.append(el('div', 'title', 'Serwery MCP'), tools);
    card.append(header);
    if (error) card.append(el('div', 'error text', error));
    if (!servers) {
      if (!error) card.append(el('div', 'muted', 'Odczytuję…'));
    } else if (servers.length === 0) {
      card.append(el('div', 'muted', 'Brak skonfigurowanych serwerów MCP.'));
    } else {
      const list = el('ul', 'mcp-list');
      list.append(...servers.map((server) => row(server, busy)));
      card.append(
        list,
        el('div', 'note', 'Włączenie i wyłączenie Claude Code zapamiętuje dla tego folderu, także na kolejne rozmowy.'),
      );
    }
    card.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close();
    });
    return card;
  }

  return {
    show(card) {
      if (!card) {
        const hadFocus = node?.contains(document.activeElement);
        node?.remove();
        node = undefined;
        shown = '';
        focused = undefined;
        if (hadFocus) leave();
        return;
      }
      const next = JSON.stringify(card);
      // Re-reads that changed nothing must not be announced again.
      if (node && next === shown) return;
      shown = next;

      const active = document.activeElement;
      if (node?.contains(active)) focused = (active as HTMLElement).dataset.key;
      else if (active !== document.body) focused = undefined;

      const fresh = render(card);
      if (node) {
        node.replaceWith(fresh);
      } else {
        container.append(fresh);
        fresh.scrollIntoView({ block: 'nearest' });
      }
      node = fresh;

      if (focused === undefined) return;
      const buttons = [...fresh.querySelectorAll('button')];
      // A reconnect button goes away once it worked.
      const wanted = [focused, focused.replace(/^reconnect:/, 'toggle:')];
      const target = wanted.map((key) => buttons.find((control) => control.dataset.key === key)).find(Boolean);
      if (target && !target.disabled) target.focus();
    },
  };
}
