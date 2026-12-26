import type { AgentSession, LoadedConversation, SessionsCard } from '../types';

export const RESUME_BUSY = 'Najpierw zatrzymaj bieżącą odpowiedź.';

export interface SessionsPanelDeps {
  session(): Promise<AgentSession>;
  /** Undefined closes the card. */
  post(card: SessionsCard | undefined): void;
  /** Nothing is being optimized, previewed or answered. */
  idle(): boolean;
  /** Changes with every submitted message and New Conversation. */
  turn(): number;
  /** Replaces the chat with the loaded conversation and closes the card. */
  resume(loaded: LoadedConversation, id: string): void;
  /** The user asked for the card, so nothing else is to be resumed. */
  opened(): void;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** State of the `/resume` card. It outlives the view, which gets it again on `restore`. */
export class SessionsPanel {
  private card: SessionsCard | undefined;
  /** Changes when the card closes, so late answers are dropped. */
  private generation = 0;
  private loading = false;

  constructor(private readonly deps: SessionsPanelDeps) {}

  open(query: string): Promise<void> {
    this.deps.opened();
    this.card = { busy: false, ...this.card, query };
    // Once: later updates must not overwrite what is being typed.
    this.deps.post({ ...this.card, focus: true });
    return this.refresh();
  }

  setQuery(query: string): void {
    if (this.card) this.card.query = query;
  }

  async refresh(): Promise<void> {
    if (!this.card || this.card.busy) return;
    const generation = this.generation;
    this.update({ busy: true, error: undefined });
    try {
      const session = await this.deps.session();
      if (generation !== this.generation) return;
      const items = await session.listConversations();
      if (generation !== this.generation) return;
      this.update({ busy: false, items });
    } catch (error) {
      if (generation !== this.generation) return;
      this.update({ busy: false, error: `Nie udało się odczytać listy rozmów. (${errorText(error)})` });
    }
  }

  async pick(id: string): Promise<void> {
    // Only a conversation that the host itself has listed, and not the current one.
    if (!this.card || this.card.busy || this.loading) return;
    if (!this.card.items?.some((item) => item.id === id && !item.current)) return;
    if (!this.deps.idle()) return this.update({ error: RESUME_BUSY });
    const generation = this.generation;
    const turn = this.deps.turn();
    this.loading = true;
    this.update({ busy: true, error: undefined });
    try {
      const session = await this.deps.session();
      if (generation !== this.generation) return;
      const loaded = await session.loadConversation(id);
      if (generation !== this.generation) return;
      // Something was sent while loading.
      if (!this.deps.idle() || turn !== this.deps.turn()) return this.update({ busy: false, error: RESUME_BUSY });
      this.deps.resume(loaded, id);
    } catch (error) {
      if (generation !== this.generation) return;
      this.update({ busy: false, error: `Nie udało się wczytać rozmowy. (${errorText(error)})` });
    } finally {
      this.loading = false;
    }
  }

  close(): void {
    if (!this.card) return;
    this.generation++;
    this.card = undefined;
    this.loading = false;
    this.deps.post(undefined);
  }

  restore(): void {
    if (this.card) this.deps.post(this.card);
  }

  private update(patch: Partial<SessionsCard>): void {
    if (!this.card) return;
    const card = { ...this.card, ...patch };
    if (card.error === undefined) delete card.error;
    this.card = card;
    this.deps.post(card);
  }
}
