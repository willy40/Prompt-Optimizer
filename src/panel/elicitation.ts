// Pending requests of MCP servers. What the user types stays here and in the view; the chat only
// keeps a record without any value.

import { checkField } from '../shared/elicitation';
import type {
  Elicitation,
  ElicitationDraft,
  ElicitationField,
  ElicitationReply,
  ElicitationValue,
  HostMessage,
} from '../types';
import { revealHidden } from '../webview/format';

/** A server cannot bury the chat under more cards than this. */
export const MAX_PENDING = 5;

export interface ElicitationPanelDeps {
  post(message: HostMessage): void;
  /** A line in the chat log. */
  record(text: string): void;
  /** Whether a request can be shown now. */
  available(): boolean;
  openExternal(url: string): Promise<boolean>;
}

interface Pending {
  request: Elicitation;
  settle(reply: ElicitationReply): void;
  draft?: ElicitationDraft;
  error?: string;
  opening?: boolean;
}

/** The content to send: known names only, empty optional fields left out; undefined when invalid. */
export function elicitationContent(
  fields: ElicitationField[],
  values: ElicitationDraft,
): Record<string, ElicitationValue> | undefined {
  const content: [string, ElicitationValue][] = [];
  for (const field of fields) {
    const checked = checkField(field, Object.hasOwn(values, field.name) ? values[field.name] : undefined);
    if (checked.error !== undefined) return undefined;
    if (checked.value !== undefined) content.push([field.name, checked.value]);
  }
  return Object.fromEntries(content);
}

export class ElicitationPanel {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly deps: ElicitationPanelDeps) {}

  request(request: Elicitation, signal: AbortSignal): Promise<ElicitationReply> {
    const { id } = request;
    if (signal.aborted || !this.deps.available() || this.pending.size >= MAX_PENDING || this.pending.has(id)) {
      return Promise.resolve({ action: 'cancel' });
    }
    return new Promise((resolve) => {
      const onAbort = () => settle({ action: 'cancel' });
      const settle = (reply: ElicitationReply) => {
        if (!this.pending.delete(id)) return;
        signal.removeEventListener('abort', onAbort);
        this.deps.post({ type: 'permission_closed', id });
        this.deps.record(this.record(request, reply));
        resolve(reply);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      const entry: Pending = { request, settle };
      this.pending.set(id, entry);
      this.show(entry);
    });
  }

  submit(id: string, values: ElicitationDraft): void {
    const entry = this.pending.get(id);
    if (entry?.request.mode !== 'form' || !entry.request.fields) return;
    const content = elicitationContent(entry.request.fields, values);
    if (content) return entry.settle({ action: 'accept', content });
    entry.draft = values;
    entry.error = 'Popraw zaznaczone pola.';
    this.show(entry);
  }

  keep(id: string, values: ElicitationDraft): void {
    const entry = this.pending.get(id);
    if (entry) entry.draft = values;
  }

  /** The click on "Otwórz w przeglądarce": the only way a URL is opened. */
  async open(id: string): Promise<void> {
    const entry = this.pending.get(id);
    if (!entry || entry.request.mode !== 'url' || !entry.request.link || entry.opening) return;
    entry.opening = true;
    let opened = false;
    try {
      opened = await this.deps.openExternal(entry.request.link.href);
    } catch {
      // Reported below, without the URL.
    }
    entry.opening = false;
    if (this.pending.get(id) !== entry) return;
    // Consent to open, not completion (MCP specification).
    if (opened) return entry.settle({ action: 'accept' });
    entry.error = 'Nie otwarto strony w przeglądarce.';
    this.show(entry);
  }

  decline(id: string): void {
    this.pending.get(id)?.settle({ action: 'decline' });
  }

  cancelAll(): void {
    for (const entry of [...this.pending.values()]) entry.settle({ action: 'cancel' });
  }

  /** For a new view. */
  restore(): void {
    for (const entry of this.pending.values()) this.show(entry);
  }

  private show({ request, draft, error }: Pending): void {
    this.deps.post({
      type: 'elicitation_request',
      request,
      ...(draft ? { draft } : {}),
      ...(error ? { error } : {}),
    });
  }

  private record(request: Elicitation, { action }: ElicitationReply): string {
    const server = `serwera „${revealHidden(request.server)}”`;
    if (action === 'decline') return `Odrzucono prośbę ${server}.`;
    if (action === 'cancel') return `Anulowano prośbę ${server}.`;
    return request.mode === 'url' ? `Otwarto w przeglądarce stronę ${server}.` : `Wysłano dane do ${server}.`;
  }
}
