import type { AgentSession, McpCard, McpServer } from '../types';

export const MCP_POLL_MS = 1000;
/** Re-reads while a server is still connecting; after that the user refreshes. */
export const MCP_MAX_POLLS = 15;

export interface McpPanelDeps {
  session(): Promise<AgentSession>;
  /** Undefined closes the card. */
  post(card: McpCard | undefined): void;
  /** Whether a view is there to show the card. */
  attached(): boolean;
  pollMs?: number;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** State of the `/mcp` card. It outlives the view, which gets it again on `restore`. */
export class McpPanel {
  private card: McpCard | undefined;
  private actionError: { name: string; message: string } | undefined;
  /** Changes when the card closes, so late answers are dropped. */
  private generation = 0;
  /** Only the answer to the newest read is shown. */
  private reads = 0;
  private polls = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly deps: McpPanelDeps) {}

  open(): Promise<void> {
    if (!this.card) this.card = { busy: false };
    else if (this.card.busy) {
      this.deps.post(this.card);
      return Promise.resolve();
    }
    return this.refresh();
  }

  async refresh(): Promise<void> {
    if (!this.card || this.card.busy) return;
    this.begin();
    await this.read();
  }

  toggle(name: string, enabled: boolean): Promise<void> {
    const verb = enabled ? 'włączyć' : 'wyłączyć';
    return this.act(name, `Nie udało się ${verb} serwera.`, (session) => session.toggleMcpServer(name, enabled));
  }

  reconnect(name: string): Promise<void> {
    return this.act(name, 'Nie udało się połączyć ponownie.', (session) => session.reconnectMcpServer(name));
  }

  close(): void {
    if (!this.card) return;
    this.generation++;
    this.stopPolling();
    this.card = undefined;
    this.actionError = undefined;
    this.deps.post(undefined);
  }

  /** The view is gone: stop re-reading, keep the card. */
  pause(): void {
    this.stopPolling();
  }

  restore(): void {
    if (!this.card) return;
    this.deps.post(this.card);
    this.polls = 0;
    this.schedule();
  }

  private begin(): void {
    this.stopPolling();
    // A re-read in flight must not end the busy state.
    this.reads++;
    this.polls = 0;
    this.actionError = undefined;
    const servers = this.card?.servers?.map(({ actionError: _, ...server }) => server);
    this.show({ ...(servers ? { servers } : {}), busy: true });
  }

  private async act(name: string, failure: string, run: (session: AgentSession) => Promise<void>): Promise<void> {
    // Only a server that the host itself has listed.
    if (!this.card || this.card.busy || !this.card.servers?.some((server) => server.name === name)) return;
    this.begin();
    const generation = this.generation;
    try {
      const session = await this.deps.session();
      if (generation !== this.generation) return;
      await run(session);
    } catch (error) {
      if (generation !== this.generation) return;
      this.actionError = { name, message: `${failure} (${errorText(error)})` };
    }
    if (generation === this.generation) await this.read();
  }

  private async read(): Promise<void> {
    const generation = this.generation;
    const read = ++this.reads;
    const stale = () => generation !== this.generation || read !== this.reads;
    let servers: McpServer[];
    try {
      const session = await this.deps.session();
      if (stale()) return;
      servers = await session.getMcpServers();
    } catch (error) {
      if (stale()) return;
      const kept = this.card?.servers;
      this.show({
        ...(kept ? { servers: kept } : {}),
        busy: false,
        error: `Nie udało się odczytać serwerów MCP. (${errorText(error)})`,
      });
      return;
    }
    if (stale()) return;
    const failed = this.actionError;
    this.show({
      servers: servers.map((server) =>
        server.name === failed?.name ? { ...server, actionError: failed.message } : server,
      ),
      busy: false,
    });
    this.schedule();
  }

  private show(card: McpCard): void {
    this.card = card;
    this.deps.post(card);
  }

  private schedule(): void {
    this.stopPolling();
    const pending = !this.card?.busy && this.card?.servers?.some((server) => server.status === 'pending');
    if (!pending || !this.deps.attached() || this.polls >= MCP_MAX_POLLS) return;
    this.timer = setTimeout(() => {
      this.polls++;
      void this.read();
    }, this.deps.pollMs ?? MCP_POLL_MS);
  }

  private stopPolling(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
