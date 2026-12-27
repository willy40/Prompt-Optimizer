import { PERMISSION_MODES } from '../shared/permissionModes';
import { isClearCommand, isCostCommand, isMcpPanelCommand, isSlashCommand, resumeSearch } from '../shared/slash';
import type {
  AgentEvent,
  AgentSession,
  ClaudeModel,
  EditorContext,
  HostMessage,
  LoadedConversation,
  OptimizeOutcome,
  PermissionBroker,
  PermissionDecision,
  PermissionMode,
  PermissionReply,
  PermissionRequest,
  Phase,
  PreviewDecision,
  PreviewText,
  PromptOptimizer,
  QuestionAnswer,
  SessionMetrics,
  SlashCommandInfo,
  UsageInfo,
  WebviewMessage,
} from '../types';
import { relativeTime } from '../webview/format';
import { cleanCommands } from './commands';
import { PermissionDiffs, type DiffDeps } from './diff';
import { contextLabel, withContext } from './editorContext';
import { ElicitationPanel } from './elicitation';
import { FileSearch, type FileSearchDeps } from './files';
import { historyMessages } from './history';
import { McpPanel } from './mcp';
import { Presets, type PresetDeps } from './presets';
import { composeAnswers } from './questions';
import { openFileRef, type OpenFileDeps } from './openFile';
import { SessionsPanel } from './sessions';
import { Transcript } from './transcript';
import { parseWebviewMessage } from './validate';

export interface ChatControllerDeps {
  optimizer: PromptOptimizer;
  /** Called lazily on the first message; may throw with a user-readable message (e.g. no folder open). */
  createSession(
    broker: PermissionBroker,
    model: ClaudeModel,
    mode: PermissionMode,
    /** To be called with the id of the conversation whenever Claude reports it. */
    onSessionId: (id: string) => void,
  ): AgentSession;
  /** Continuing the last conversation at startup (SPEC 3.10). */
  lastConversation?: LastConversation;
  initialModel: ClaudeModel;
  initialMode?: PermissionMode;
  /** The user's own picks, for the next start. */
  rememberModel?(model: ClaudeModel): void;
  rememberMode?(mode: PermissionMode): void;
  getAutoSend(): boolean;
  getOptimizerEnabled(): boolean;
  setOptimizerEnabled(enabled: boolean): PromiseLike<void>;
  getEditorContext(): EditorContext | undefined;
  getContextEnabled(): boolean;
  setContextEnabled(enabled: boolean): PromiseLike<void>;
  /** The `@` picker and file references of answers. */
  files: FileSearchDeps & OpenFileDeps;
  /** Opens a checked URL of an MCP server in the browser; false when it did not happen. */
  openExternal?(url: string): PromiseLike<boolean>;
  /** The diff of `Edit` and `Write` approval cards. */
  diff?: DiffDeps;
  /** A tool or a turn has ended, so files may differ from what the editors show. */
  filesChanged?(): void;
  /** Asks for a file and writes the text there; reports its own failures. */
  saveText?(text: string): PromiseLike<void>;
  /** The optimizer presets of the workspace and the remembered pick. */
  presets?: PresetDeps;
  /** Delay between re-reads of MCP servers that are still connecting. */
  mcpPollMs?: number;
}

export interface LastConversation {
  enabled(): boolean;
  /** Undefined when nothing was ever remembered, empty when the panel was left empty. */
  get(): string | undefined;
  set(id: string): void;
  /** How long the load may take; a message sent meanwhile waits no longer. */
  timeoutMs?: number;
}

/** A load in progress; `cancel` also releases who waits for `done`. */
interface Continuing {
  done: Promise<void>;
  cancel(): void;
}

const CONTINUE_TIMEOUT_MS = 5000;

type Preview =
  | { kind: 'optimized'; id: string; original: string; optimized: string }
  | { kind: 'failed'; id: string; original: string; error: string };

interface PendingPermission {
  request: PermissionRequest;
  settle(reply: PermissionReply): void;
  /** Choices in a question card, for a new view. */
  draft?: QuestionAnswer[];
}

const NO_METRICS: SessionMetrics = {
  costUsd: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function modelFromId(id: string): ClaudeModel | undefined {
  const lower = id.toLowerCase();
  return (['sonnet', 'opus', 'haiku'] as const).find((model) => lower.includes(model));
}

export class ChatController {
  private readonly deps: ChatControllerDeps;
  private readonly transcript = new Transcript();
  private readonly pending = new Map<string, PendingPermission>();
  private readonly broker: PermissionBroker = {
    request: (request, signal) => this.requestPermission(request, signal),
    elicit: (request, signal) => this.elicitations.request(request, signal),
  };
  private readonly elicitations: ElicitationPanel;
  private readonly diffs: PermissionDiffs;

  private post: ((message: HostMessage) => void) | undefined;
  private readonly mcp: McpPanel;
  private readonly sessions: SessionsPanel;
  private readonly fileSearch: FileSearch;
  private readonly presets: Presets | undefined;
  /** A save dialog is open. */
  private saving = false;
  private session: AgentSession | undefined;
  private unsubscribe: (() => void) | undefined;
  private phase: Phase = 'idle';
  private model: ClaudeModel;
  /** Mode in effect, shown by the picker. */
  private mode: PermissionMode;
  /** Mode the user picked last; a new conversation starts with it. */
  private userMode: PermissionMode;
  private usage: UsageInfo | undefined;
  private usageRequest = 0;
  /** Claude's slash commands, as last sent to the view. */
  private commands: SlashCommandInfo[] = [];
  private commandsRequest = 0;
  /** Taken on submit, so changes in the editor during the preview do not matter. */
  private turnContext: EditorContext | undefined;
  private shownContext: string | undefined;
  private preview: Preview | undefined;
  private previewCounter = 0;
  private optimizeAbort: AbortController | undefined;
  /** What the view reported, so that another view can take over. */
  private draft: string | undefined;
  private previewText: PreviewText | undefined;
  private submitted = '';
  private resetting: Promise<void> | undefined;
  /** Changes whenever earlier asynchronous work becomes stale. */
  private turn = 0;
  private sendStarted = false;
  private stopping = false;
  private turnFailed = false;
  /** The running turn is a `/model` command, so a model change in it is the user's pick. */
  private modelCommand = false;
  /** False from New Conversation until the next send, so the old turn cannot leak in. */
  private acceptEvents = false;
  private disposed = false;
  /** The last conversation is looked for once, when the first view shows the chat. */
  private continueChecked = false;
  private continuing: Continuing | undefined;
  /** `/clear` was run: the id reported in that turn is not to be remembered. */
  private cleared = false;

  constructor(deps: ChatControllerDeps) {
    this.deps = deps;
    this.model = deps.initialModel;
    this.mode = this.userMode = deps.initialMode ?? 'default';
    this.fileSearch = new FileSearch(deps.files);
    this.presets = deps.presets && new Presets(deps.presets, (message) => this.send(message));
    this.diffs = new PermissionDiffs(deps.diff, (message) => this.send(message));
    const readySession = async () => {
      if (this.resetting) await this.resetting;
      if (this.disposed) throw new Error('Panel został zamknięty.');
      return this.ensureSession();
    };
    this.sessions = new SessionsPanel({
      session: readySession,
      post: (card) => this.send(card ? { type: 'sessions', card } : { type: 'sessions' }),
      idle: () => this.phase === 'idle' && !this.resetting,
      turn: () => this.turn,
      resume: (loaded, id) => this.resumeConversation(loaded, id),
      opened: () => this.continuing?.cancel(),
    });
    this.elicitations = new ElicitationPanel({
      post: (message) => this.send(message),
      record: (text) => this.emit({ type: 'note', text }),
      // Also between turns: a server can ask while it connects or works in the background.
      available: () => !this.disposed && this.post !== undefined && !this.resetting && !this.stopping,
      openExternal: async (url) => (await deps.openExternal?.(url)) ?? false,
    });
    this.mcp = new McpPanel({
      session: readySession,
      post: (card) => this.send(card ? { type: 'mcp', card } : { type: 'mcp' }),
      attached: () => this.post !== undefined,
      pollMs: deps.mcpPollMs,
    });
  }

  attach(post: (message: HostMessage) => void): () => void {
    this.post = post;
    return () => {
      if (this.post !== post) return;
      this.denyAll();
      this.post = undefined;
      this.elicitations.cancelAll();
      this.mcp.pause();
    };
  }

  async handle(message: WebviewMessage): Promise<void> {
    const parsed = parseWebviewMessage(message);
    if (!parsed || this.disposed) return;
    switch (parsed.type) {
      case 'ready':
        this.draft ??= parsed.draft;
        this.restore();
        void this.presets?.refresh();
        // The load refreshes both itself, so that Claude is not started twice.
        if (this.continueLast()) return;
        void this.refreshUsage();
        void this.refreshCommands();
        return;
      case 'commands_request':
        return this.refreshCommands();
      case 'draft':
        this.draft = parsed.draft;
        this.previewText = parsed.preview;
        return;
      case 'refresh_usage':
        return this.refreshUsage();
      case 'file_search': {
        const { id, query, fresh } = parsed;
        const files = await this.fileSearch.search(id, query, fresh);
        if (files) this.send({ type: 'file_results', id, files });
        return;
      }
      case 'open_file':
        return openFileRef(this.deps.files, parsed);
      case 'save_selection':
        return this.saveSelection(parsed.text);
      case 'presets_request':
        return this.presets?.refresh();
      case 'set_preset':
        return this.presets?.pick(parsed.name);
      case 'mcp_toggle':
        return this.mcp.toggle(parsed.name, parsed.enabled);
      case 'mcp_reconnect':
        return this.mcp.reconnect(parsed.name);
      case 'mcp_refresh':
        return this.mcp.refresh();
      case 'mcp_close':
        this.mcp.close();
        return;
      case 'sessions_pick':
        this.continuing?.cancel();
        return this.sessions.pick(parsed.id);
      case 'sessions_query':
        this.sessions.setQuery(parsed.query);
        return;
      case 'sessions_refresh':
        return this.sessions.refresh();
      case 'sessions_close':
        this.sessions.close();
        return;
      case 'submit':
        return this.submit(parsed.text);
      case 'preview_decision':
        return this.decidePreview(parsed.id, parsed.decision);
      case 'permission_decision':
        this.decidePermission(parsed.id, parsed.decision);
        return;
      case 'show_diff':
        return this.diffs.show(parsed.id);
      case 'question_answer':
        this.answerQuestion(parsed.id, parsed.answers);
        return;
      case 'question_skip':
        this.question(parsed.id)?.settle('skip');
        return;
      case 'question_draft': {
        const entry = this.question(parsed.id);
        if (entry) entry.draft = parsed.answers;
        return;
      }
      case 'elicitation_submit':
        this.elicitations.submit(parsed.id, parsed.values);
        return;
      case 'elicitation_draft':
        this.elicitations.keep(parsed.id, parsed.values);
        return;
      case 'elicitation_open':
        return this.elicitations.open(parsed.id);
      case 'elicitation_decline':
        this.elicitations.decline(parsed.id);
        return;
      case 'stop':
        return this.stop();
      case 'new_conversation':
        return this.newConversation();
      case 'set_model':
        return this.setModel(parsed.model);
      case 'set_permission_mode':
        return this.setPermissionMode(parsed.mode);
      case 'set_optimizer_enabled':
        return this.updateSetting(() => this.deps.setOptimizerEnabled(parsed.enabled));
      case 'set_context_enabled':
        return this.updateSetting(() => this.deps.setContextEnabled(parsed.enabled));
    }
  }

  async newConversation(): Promise<void> {
    if (this.disposed) return;
    const wasRunning = this.phase === 'running' && this.sendStarted;
    this.continueChecked = true;
    this.continuing?.cancel();
    this.deps.lastConversation?.set('');
    this.abandonTurn();
    this.acceptEvents = false;
    this.transcript.clear();
    this.phase = 'idle';
    this.mode = this.userMode;
    this.mcp.close();
    this.sessions.close();
    this.send({ type: 'conversation_reset' });
    this.postState();

    const session = this.session;
    if (!session) return;
    const previous = this.resetting;
    const next = (async () => {
      await previous;
      if (wasRunning) {
        try {
          await session.interrupt();
        } catch {
          // reset() below drops the turn anyway.
        }
      }
      try {
        await session.reset();
      } catch (error) {
        this.reportError(error);
      }
    })();
    this.resetting = next;
    await next;
    if (this.resetting === next) this.resetting = undefined;
  }

  /** Like New Conversation, but the log and the session are those of a stored conversation. */
  private resumeConversation(loaded: LoadedConversation, id: string): void {
    // First, because it can refuse.
    loaded.resume();
    this.abandonTurn();
    this.mcp.close();
    this.sessions.close();
    this.showConversation(loaded, id);
    void this.refreshUsage();
    void this.refreshCommands();
  }

  /** Replaces the log with a conversation that has just been resumed. */
  private showConversation(loaded: LoadedConversation, id: string): void {
    this.acceptEvents = false;
    this.cleared = false;
    this.deps.lastConversation?.set(id);
    this.transcript.clear();
    this.mode = this.userMode;
    this.send({ type: 'conversation_reset' });
    this.postState();
    for (const message of historyMessages(loaded.history)) this.emit(message);
  }

  /** True when a load has started; it refreshes usage and commands once it ends. */
  private continueLast(): boolean {
    if (this.continueChecked) return false;
    this.continueChecked = true;
    const last = this.deps.lastConversation;
    if (!last?.enabled() || last.get() === '') return false;
    if (this.phase !== 'idle' || this.transcript.messages().length) return false;

    let resolve!: () => void;
    const loading: Continuing = {
      done: new Promise<void>((done) => (resolve = done)),
      cancel: () => {
        clearTimeout(timer);
        if (this.continuing === loading) this.continuing = undefined;
        resolve();
      },
    };
    const timer = setTimeout(loading.cancel, last.timeoutMs ?? CONTINUE_TIMEOUT_MS);
    this.continuing = loading;
    void this.loadLast(loading, last.get()).finally(loading.cancel);
    void loading.done.then(() => {
      void this.refreshUsage();
      void this.refreshCommands();
    });
    return true;
  }

  /** Never reports a failure: the panel then just stays empty. */
  private async loadLast(loading: Continuing, id: string | undefined): Promise<void> {
    try {
      if (this.disposed) return;
      const session = this.ensureSession();
      const items = await session.listConversations();
      // Cancelled or too late.
      if (this.continuing !== loading) return;
      // Only when nothing was ever remembered: the newest may be in use elsewhere.
      const item = id === undefined ? items[0] : items.find((entry) => entry.id === id);
      if (!item) return;
      const loaded = await session.loadConversation(item.id);
      if (this.continuing !== loading) return;
      loaded.resume();
      this.showConversation(loaded, item.id);
      const when = relativeTime(item.updatedAt, Date.now());
      this.emit({ type: 'note', text: `Wznowiono ostatnią rozmowę (${when}).` });
      // The reset above emptied the view's cards.
      this.mcp.restore();
    } catch {
      // No folder, no transcript or an unreadable one.
    }
  }

  refreshState(): void {
    this.postState();
  }

  /** The active editor or its selection changed. */
  editorChanged(): void {
    const context = this.deps.getEditorContext();
    const label = context && contextLabel(context);
    if (label === this.shownContext) return;
    this.shownContext = label;
    this.postEditorContext();
  }

  dispose(): void {
    if (this.disposed) return;
    this.continuing?.cancel();
    this.abandonTurn();
    this.mcp.close();
    this.sessions.close();
    this.disposed = true;
    this.acceptEvents = false;
    this.post = undefined;
    this.unsubscribe?.();
    this.session?.dispose();
    this.session = undefined;
  }

  private abandonTurn(): void {
    this.turn++;
    this.optimizeAbort?.abort();
    this.optimizeAbort = undefined;
    this.denyAll();
    this.elicitations.cancelAll();
    this.preview = undefined;
    this.sendStarted = false;
    this.stopping = false;
  }

  private send(message: HostMessage): void {
    this.post?.(message);
  }

  /** Posts a message that belongs to the chat log. */
  private emit(message: HostMessage): void {
    this.transcript.add(message);
    this.send(message);
  }

  private reportError(error: unknown): void {
    if (this.disposed) return;
    this.emit({ type: 'agent_event', event: { type: 'error', message: errorText(error) } });
  }

  private postState(): void {
    this.send({
      type: 'state',
      state: {
        phase: this.phase,
        model: this.model,
        permissionMode: this.mode,
        optimizerEnabled: this.deps.getOptimizerEnabled(),
        contextEnabled: this.deps.getContextEnabled(),
      },
    });
  }

  private postEditorContext(): void {
    const label = this.shownContext;
    this.send(label === undefined ? { type: 'editor_context' } : { type: 'editor_context', label });
  }

  private setPhase(phase: Phase): void {
    this.phase = phase;
    this.postState();
  }

  private restore(): void {
    this.send({ type: 'conversation_reset' });
    this.postState();
    // Before the preview, which takes its edited text from this.
    this.postDraft();
    if (this.usage) this.send({ type: 'usage', usage: this.usage });
    if (this.commands.length) this.send({ type: 'commands', commands: this.commands });
    const context = this.deps.getEditorContext();
    this.shownContext = context && contextLabel(context);
    // A new view shows no context by itself.
    if (this.shownContext !== undefined) this.postEditorContext();
    for (const message of this.transcript.messages()) this.send(message);
    this.postPreview();
    this.postPermissions();
    this.elicitations.restore();
    this.mcp.restore();
    this.sessions.restore();
  }

  private postDraft(): void {
    const { draft, previewText, preview, phase, submitted } = this;
    if (draft === undefined) return;
    this.send({
      type: 'draft',
      draft,
      ...(previewText && previewText.id === preview?.id ? { preview: previewText } : {}),
      ...(phase === 'optimizing' ? { submitted } : {}),
    });
  }

  private postPreview(): void {
    const preview = this.preview;
    if (!preview) return;
    if (preview.kind === 'optimized') {
      const { id, original, optimized } = preview;
      this.send({ type: 'preview', id, original, optimized });
    } else {
      const { id, original, error } = preview;
      this.send({ type: 'optimize_failed', id, original, error });
    }
  }

  private postPermissions(): void {
    for (const { request, draft } of this.pending.values()) {
      this.send({ type: 'permission_request', request, ...(draft ? { draft } : {}) });
    }
    this.diffs.restore();
  }

  private async saveSelection(text: string): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    try {
      await this.deps.saveText?.(text);
    } catch {
      // Nothing for the log: a message there would cut a streaming answer in two.
    } finally {
      this.saving = false;
    }
  }

  /** `/cost` and `/usage`: answered here, whatever the phase. */
  private showMetrics(command: string): void {
    // While resetting, the session still holds the dropped conversation's totals.
    const metrics = (!this.resetting && this.session?.getMetrics()) || NO_METRICS;
    this.emit({ type: 'session_metrics', command, metrics });
  }

  private async submit(text: string): Promise<void> {
    if (isCostCommand(text)) return this.showMetrics(text.trim());
    // In any phase: the card never reaches Azure or the conversation.
    if (isMcpPanelCommand(text)) return this.mcp.open();
    const search = resumeSearch(text);
    if (search !== undefined) return this.sessions.open(search);
    if (this.phase !== 'idle' || !text.trim()) return;
    const turn = ++this.turn;
    const abort = new AbortController();
    this.optimizeAbort = abort;
    this.submitted = text;
    this.turnContext = this.deps.getContextEnabled() ? this.deps.getEditorContext() : undefined;
    this.setPhase('optimizing');

    // The message belongs to the conversation being loaded, unless it empties it anyway.
    if (isClearCommand(text)) this.continuing?.cancel();
    if (this.continuing) {
      await this.continuing.done;
      if (turn !== this.turn) return;
    }

    let outcome: OptimizeOutcome;
    try {
      outcome = await this.deps.optimizer.optimize(text, abort.signal);
    } catch (error) {
      outcome = { kind: 'failed', error: errorText(error) };
    }
    if (turn !== this.turn) return;
    this.optimizeAbort = undefined;

    if (outcome.kind === 'skipped') return this.runTurn(text, text);
    if (outcome.kind === 'optimized' && this.deps.getAutoSend()) {
      return this.runTurn(outcome.text, text);
    }
    const id = `preview-${++this.previewCounter}`;
    this.preview =
      outcome.kind === 'optimized'
        ? { kind: 'optimized', id, original: text, optimized: outcome.text }
        : { kind: 'failed', id, original: text, error: outcome.error };
    // State first: the webview drops preview cards on any other phase.
    this.setPhase('awaiting_preview');
    this.postPreview();
  }

  private async decidePreview(id: string, decision: PreviewDecision): Promise<void> {
    const preview = this.preview;
    if (this.phase !== 'awaiting_preview' || !preview || preview.id !== id) return;
    if (decision.action === 'send') {
      if (preview.kind !== 'optimized' || !decision.text.trim()) return;
      this.preview = undefined;
      return this.runTurn(decision.text, preview.original);
    }
    this.preview = undefined;
    if (decision.action === 'send_original') return this.runTurn(preview.original, preview.original);
    this.setPhase('idle');
  }

  private async runTurn(sent: string, original: string): Promise<void> {
    const turn = this.turn;
    this.sendStarted = false;
    this.stopping = false;
    this.turnFailed = false;
    this.modelCommand = /^\/model(?:\s|$)/.test(sent.trim());
    // Anything appended to a slash command would become its argument.
    const context = isSlashCommand(sent) ? undefined : this.turnContext;
    this.emit({
      type: 'user_message',
      sent,
      ...(sent === original ? {} : { original }),
      ...(context ? { context: contextLabel(context) } : {}),
    });
    this.setPhase('running');
    try {
      if (this.resetting) await this.resetting;
      if (turn !== this.turn) return;
      const session = this.ensureSession();
      this.cleared = false;
      this.acceptEvents = true;
      this.sendStarted = true;
      await session.send(context ? withContext(sent, context) : sent);
    } catch (error) {
      if (turn === this.turn && !this.turnFailed) this.reportError(error);
    }
    this.finishTurn(turn);
  }

  private finishTurn(turn: number): void {
    if (turn !== this.turn || this.phase !== 'running') return;
    this.denyAll();
    this.sendStarted = false;
    this.stopping = false;
    this.modelCommand = false;
    this.setPhase('idle');
    void this.refreshUsage();
    void this.refreshCommands();
  }

  /** On the connection of the chat. On failure the last list stays. */
  private async refreshCommands(): Promise<void> {
    const request = ++this.commandsRequest;
    try {
      if (this.resetting) await this.resetting;
      if (this.disposed) return;
      const commands = await this.ensureSession().getCommands();
      // A newer read or a pushed list wins.
      if (request === this.commandsRequest) this.showCommands(commands);
    } catch {
      // No folder is open, or Claude did not start. The first message reports that.
    }
  }

  private showCommands(list: SlashCommandInfo[]): void {
    if (this.disposed) return;
    const commands = cleanCommands(list);
    // The same list is not sent again, so an open popup does not move.
    if (JSON.stringify(commands) === JSON.stringify(this.commands)) return;
    this.commands = commands;
    this.send({ type: 'commands', commands });
  }

  private async refreshUsage(): Promise<void> {
    const request = ++this.usageRequest;
    let usage: UsageInfo | undefined;
    try {
      if (this.resetting) await this.resetting;
      if (this.disposed) return;
      usage = await this.ensureSession().getUsage();
    } catch {
      // No folder is open. The first message reports that.
      return;
    }
    // On failure the last known value stays.
    if (!usage || this.disposed || request !== this.usageRequest) return;
    this.usage = usage;
    this.send({ type: 'usage', usage });
  }

  private ensureSession(): AgentSession {
    if (!this.session) {
      const session = this.deps.createSession(this.broker, this.model, this.mode, (id) => this.rememberSession(id));
      this.unsubscribe = session.onEvent((event) => this.onAgentEvent(event));
      this.session = session;
    }
    return this.session;
  }

  private rememberSession(id: string): void {
    if (this.disposed || this.resetting || this.cleared || !this.acceptEvents) return;
    this.deps.lastConversation?.set(id);
  }

  private onAgentEvent(event: AgentEvent): void {
    if (this.disposed) return;
    // Also wanted before the first message; only the conversation being dropped is ignored.
    if (event.type === 'permission_mode_changed') {
      if (this.resetting) return;
      this.mode = event.mode;
      this.postState();
      return;
    }
    if (event.type === 'commands_changed') {
      this.commandsRequest++;
      this.showCommands(event.commands);
      return;
    }
    // A server's confirmation can come between turns.
    if (event.type === 'note') {
      if (!this.resetting) this.emit({ type: 'agent_event', event });
      return;
    }
    // Also for a dropped conversation, whose tools may have written files.
    if (event.type === 'tool_end' || event.type === 'turn_end' || event.type === 'error') this.deps.filesChanged?.();
    if (!this.acceptEvents) return;
    switch (event.type) {
      case 'conversation_reset':
        this.cleared = true;
        this.deps.lastConversation?.set('');
        this.transcript.clear();
        this.mcp.close();
        this.sessions.close();
        this.send({ type: 'conversation_reset' });
        this.postState();
        this.postPermissions();
        this.elicitations.restore();
        return;
      case 'model_changed': {
        const model = modelFromId(event.model);
        if (model) {
          this.model = model;
          // Not a refusal fallback or another switch of Claude's own.
          if (this.modelCommand) this.deps.rememberModel?.(model);
          this.postState();
        }
        return;
      }
      case 'turn_end':
      case 'error':
        if (event.type === 'error') this.turnFailed = true;
        this.emit({ type: 'agent_event', event });
        if (this.sendStarted) this.finishTurn(this.turn);
        return;
      default:
        this.emit({ type: 'agent_event', event });
    }
  }

  private async stop(): Promise<void> {
    if (this.phase !== 'idle') this.elicitations.cancelAll();
    if (this.phase === 'optimizing' || this.phase === 'awaiting_preview') {
      this.abandonTurn();
      this.setPhase('idle');
      return;
    }
    if (this.phase !== 'running' || this.stopping) return;
    if (!this.sendStarted || !this.session) {
      // Nothing reached Claude yet, so there is nothing to interrupt.
      this.abandonTurn();
      this.emit({ type: 'agent_event', event: { type: 'turn_end', reason: 'interrupted' } });
      this.setPhase('idle');
      return;
    }
    this.stopping = true;
    this.denyAll();
    try {
      await this.session.interrupt();
    } catch (error) {
      this.stopping = false;
      this.reportError(error);
    }
  }

  private async setModel(model: ClaudeModel): Promise<void> {
    const previous = this.model;
    this.model = model;
    this.postState();
    try {
      await this.session?.setModel(model);
      // A newer pick may have overtaken this one.
      if (this.model === model) this.deps.rememberModel?.(model);
    } catch (error) {
      if (this.model === model) this.model = previous;
      this.reportError(error);
      this.postState();
    }
  }

  private async setPermissionMode(mode: PermissionMode): Promise<void> {
    try {
      this.mode = this.userMode = this.session ? await this.session.setPermissionMode(mode) : mode;
      this.deps.rememberMode?.(this.userMode);
    } catch (error) {
      const wanted = PERMISSION_MODES[mode].label;
      const kept = PERMISSION_MODES[this.mode].label;
      this.reportError(
        `Nie udało się włączyć trybu „${wanted}”. Nadal obowiązuje tryb „${kept}”. (${errorText(error)})`,
      );
    }
    // Also puts the picker back after a refusal.
    this.postState();
  }

  private async updateSetting(update: () => PromiseLike<void>): Promise<void> {
    try {
      await update();
    } catch (error) {
      this.reportError(error);
    }
    this.postState();
  }

  private requestPermission(
    request: PermissionRequest,
    signal: AbortSignal,
  ): Promise<PermissionReply> {
    const unusable =
      signal.aborted ||
      this.disposed ||
      !this.post ||
      !this.acceptEvents ||
      this.phase !== 'running' ||
      this.stopping ||
      this.pending.has(request.id);
    if (unusable) return Promise.resolve('deny');

    return new Promise((resolve) => {
      const onAbort = () => settle('deny');
      const settle = (reply: PermissionReply) => {
        if (!this.pending.delete(request.id)) return;
        signal.removeEventListener('abort', onAbort);
        this.diffs.remove(request.id);
        this.send({ type: 'permission_closed', id: request.id });
        resolve(reply);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.pending.set(request.id, { request, settle });
      this.send({ type: 'permission_request', request });
      this.diffs.add(request.id, request.toolName, request.input);
    });
  }

  private decidePermission(id: string, decision: PermissionDecision): void {
    const entry = this.pending.get(id);
    // A question takes only its own messages.
    if (!entry || entry.request.questions) return;
    const downgrade = decision === 'allow_always' && !entry.request.canAlwaysAllow;
    entry.settle(downgrade ? 'allow' : decision);
  }

  /** The pending request with that id, if it is a question. */
  private question(id: string): PendingPermission | undefined {
    const entry = this.pending.get(id);
    return entry?.request.questions ? entry : undefined;
  }

  private answerQuestion(id: string, answers: QuestionAnswer[]): void {
    const entry = this.question(id);
    if (!entry) return;
    const texts = composeAnswers(entry.request.questions!, answers);
    if (texts) entry.settle({ answers: texts });
  }

  private denyAll(): void {
    for (const entry of [...this.pending.values()]) entry.settle('deny');
  }
}
