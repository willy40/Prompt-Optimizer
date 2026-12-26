// Turns tool input into labelled text sections. Nothing is ever shortened. No DOM.

import type { ConversationInfo, McpServer } from '../types';

export interface Section {
  label: string;
  text: string;
}

type Field = readonly [key: string, label: string];

const SHAPES: Record<string, readonly Field[]> = {
  Bash: [['command', 'Polecenie']],
  PowerShell: [['command', 'Polecenie']],
  Edit: [
    ['file_path', 'Plik'],
    ['old_string', 'Stary tekst'],
    ['new_string', 'Nowy tekst'],
  ],
  Write: [
    ['file_path', 'Plik'],
    ['content', 'Zawartość'],
  ],
};

/** Makes characters that could disguise a command (bidi overrides, zero width) visible. */
export function revealHidden(text: string): string {
  return text.replace(
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]|\r(?!\n)/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

export function formatToolInput(toolName: string, input: Record<string, unknown>): Section[] {
  // Has no parameters, so there is nothing to show.
  if (toolName === 'EnterPlanMode' && !Object.keys(input).length) return [];
  const shape = Object.hasOwn(SHAPES, toolName) ? SHAPES[toolName] : undefined;
  if (!shape || !shape.every(([key]) => typeof input[key] === 'string')) {
    return [{ label: 'Dane wejściowe', text: revealHidden(JSON.stringify(input, null, 2)) }];
  }
  const sections = shape.map(([key, label]) => ({ label, text: revealHidden(String(input[key])) }));
  const shown = new Set(shape.map(([key]) => key));
  const rest = Object.entries(input).filter(([key]) => !shown.has(key));
  if (rest.length) {
    sections.push({
      label: 'Pozostałe parametry',
      text: revealHidden(JSON.stringify(Object.fromEntries(rest), null, 2)),
    });
  }
  return sections;
}

export interface NetworkHost {
  /** As received, with hidden characters escaped. */
  host: string;
  /** Set when the name is not plain ASCII, or is punycode. */
  warning?: string;
}

/**
 * The host a sandboxed command wants to reach. The documented input of `SandboxNetworkAccess` is
 * `host`; anything else gives undefined, so that the generic card shows all of it.
 */
export function networkHost(toolName: string, input: Record<string, unknown>): NetworkHost | undefined {
  const { host } = input;
  if (toolName !== 'SandboxNetworkAccess' || Object.keys(input).length !== 1) return undefined;
  if (typeof host !== 'string' || !host || host.length > 300 || /[\s/\\?#@]/.test(host)) return undefined;
  let ascii: string;
  try {
    ascii = new URL(`http://${host}`).hostname;
  } catch {
    return undefined;
  }
  const plain = /^[\x21-\x7e]+$/.test(host) && !/(^|\.)xn--/i.test(ascii);
  return {
    host: revealHidden(host),
    ...(plain ? {} : { warning: `Uwaga: nazwa hosta nie jest zwykłym ASCII. Punycode: ${ascii}` }),
  };
}

export interface CardWording {
  isPlan: boolean;
  heading: string;
  allow: string;
  deny: string;
  /** A sentence shown instead of the raw input. */
  text?: string;
  warning?: string;
}

/** Wording of a permission card. `ExitPlanMode` asks to start implementing, even when it brings no plan. */
export function cardWording(toolName: string, input: Record<string, unknown> = {}): CardWording {
  if (toolName === 'ExitPlanMode') {
    return { isPlan: true, heading: 'Plan do akceptacji', allow: 'Zacznij wdrażać', deny: 'Planuj dalej' };
  }
  const plain = { isPlan: false, allow: 'Zezwól', deny: 'Odmów' };
  const network = networkHost(toolName, input);
  if (network) {
    const { host, warning } = network;
    const text = 'Polecenie uruchomione w piaskownicy chce połączyć się z tym hostem.';
    return { ...plain, heading: `Dostęp do sieci: ${host}`, text, ...(warning ? { warning } : {}) };
  }
  if (toolName === 'EnterPlanMode' && !Object.keys(input).length) {
    const text = 'Claude chce najpierw przygotować plan, bez zmian w plikach.';
    return { isPlan: false, heading: 'Tryb planowania', allow: 'Przejdź do planowania', deny: 'Nie planuj', text };
  }
  return { ...plain, heading: `Zgoda na narzędzie: ${toolName}` };
}

/** The plan Claude asks to start on, or undefined when this is not a readable plan request. */
export function planText(toolName: string, input: Record<string, unknown>): string | undefined {
  const { plan } = input;
  return toolName === 'ExitPlanMode' && typeof plan === 'string' && plan.trim() ? revealHidden(plan) : undefined;
}

/** One-line hint for the tool entry in the log; the full input is shown when expanded. */
export function toolSummary(input: Record<string, unknown>, toolName?: string): string {
  if (toolName === 'EnterPlanMode') return 'Przejście w tryb planowania';
  for (const key of ['command', 'file_path', 'pattern', 'url', 'description']) {
    const value = input[key];
    if (typeof value === 'string' && value) return revealHidden(value.split('\n')[0] ?? '');
  }
  return '';
}

const SCOPES: Record<string, string> = {
  project: 'projekt (.mcp.json)',
  user: 'użytkownik',
  local: 'lokalny',
  claudeai: 'claude.ai',
  managed: 'organizacja',
  enterprise: 'organizacja',
  dynamic: 'dynamiczny',
};

export function serverDetails({ scope, toolCount }: McpServer): string {
  const parts: string[] = [];
  if (scope) parts.push(`Źródło: ${Object.hasOwn(SCOPES, scope) ? SCOPES[scope] : scope}`);
  if (toolCount !== undefined) parts.push(`Narzędzia: ${toolCount}`);
  return parts.join(' · ');
}

export const MAX_SHOWN = 50;

/** The conversations whose title or first prompt contains the search text. */
export function filterConversations(items: ConversationInfo[], query: string): ConversationInfo[] {
  const wanted = query.trim().toLocaleLowerCase('pl');
  const matches = wanted
    ? items.filter((item) => `${item.title}\n${item.firstPrompt ?? ''}`.toLocaleLowerCase('pl').includes(wanted))
    : items;
  return matches.slice(0, MAX_SHOWN);
}

/** "5 min temu", "wczoraj 14:20", or the date when older. */
export function relativeTime(then: number, now: number): string {
  const minutes = Math.floor((now - then) / 60_000);
  if (minutes < 1) return 'przed chwilą';
  if (minutes < 60) return `${minutes} min temu`;
  const date = new Date(then);
  const today = new Date(now);
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return `${Math.floor(minutes / 60)} godz. temu`;
  if (date.toDateString() === yesterday.toDateString()) {
    return `wczoraj ${date.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}`;
  }
  const year = date.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' as const };
  return date.toLocaleDateString('pl-PL', { day: 'numeric', month: 'short', ...year });
}
