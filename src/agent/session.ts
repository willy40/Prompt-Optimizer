import { randomUUID, type UUID } from 'node:crypto';
import type {
  getSessionMessages as sdkGetSessionMessages,
  HookCallback,
  listSessions as sdkListSessions,
  Options,
  Query,
  query as sdkQuery,
  SDKAssistantMessage,
  SDKMessage,
  SDKPartialAssistantMessage,
  PermissionMode as SdkPermissionMode,
  SDKResultMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { isPermissionMode } from '../shared/permissionModes';
import type {
  AgentEvent,
  AgentSession,
  ClaudeModel,
  ConversationInfo,
  LoadedConversation,
  McpServer,
  PermissionBroker,
  PermissionMode,
  Question,
  SessionMetrics,
  SlashCommandInfo,
  TurnUsage,
  UsageInfo,
} from '../types';
import { toCommands } from './commands';
import { createOnElicitation } from './elicitation';
import { buildAgentEnv } from './env';
import { historyTokens, toConversationInfo, toHistory } from './history';
import { InputQueue } from './inputQueue';
import { mcpSecrets, redact, toMcpServer } from './mcp';
import { assistantErrorMessage, errorText, refusalNote, resultErrorMessage, withDetail } from './messages';
import { createCanUseTool } from './permissions';
import { parseQuestions, QUESTION_TOOL, questionRecord } from './questions';
import { readSessionCost, readUsage } from './usage';

export interface AgentSessionDeps {
  cwd: string;
  model: ClaudeModel;
  /** Mode picked before the session was created. Default `default`. */
  permissionMode?: PermissionMode;
  broker: PermissionBroker;
  /** The id of the conversation, each time `init` reports it. */
  onSessionId?: (id: string) => void;
  /** Default `process.env`, filtered by `buildAgentEnv`. */
  env?: NodeJS.ProcessEnv;
  pathToClaudeCodeExecutable?: string;
  /** Injected in tests. */
  query?: typeof sdkQuery;
  listSessions?: typeof sdkListSessions;
  getSessionMessages?: typeof sdkGetSessionMessages;
}

/** The panel makes these clickable, see src/webview/fileRefs.ts. */
const PANEL_PROMPT =
  'The chat panel turns `relative/path.ext:line` into clickable links. Write file references that way, ' +
  'relative to the working directory, with one line number per reference.';

const BUSY = 'Claude jeszcze odpowiada. Poczekaj na koniec tury albo ją zatrzymaj.';
const DISPOSED = 'Sesja Claude została zamknięta.';
const PROCESS_DIED = 'Proces Claude zakończył się nieoczekiwanie. Następna wiadomość uruchomi go ponownie.';
const START_FAILED = 'Nie udało się uruchomić Claude.';
const RESUME_MISSING =
  'Nie można wznowić tej rozmowy: jej zapis już nie istnieje. Następna wiadomość zacznie nową rozmowę.';
const NOT_STORED = 'Nie znaleziono zapisu tej rozmowy.';
/** More than the card shows, so that its search reaches further back. */
export const MAX_LISTED = 200;

interface Turn {
  uuid: UUID;
  interrupted: boolean;
  /** The CLI has sent something since the prompt was queued. */
  started: boolean;
  hasText: boolean;
  /** The model changed during this turn, so the turn's `init` may still name the old one. */
  modelSwitched: boolean;
  /** Same for a permission mode picked during this turn. */
  modeSwitched: boolean;
  /** Assistant-level error, reported when the turn ends. */
  error?: string;
  finish: () => void;
}

/** One SDK query and everything that dies with it. */
interface Connection {
  query: Query;
  input: InputQueue<SDKUserMessage>;
  abort: AbortController;
  resumed: boolean;
  initialized: boolean;
  lastTurnFailed: boolean;
  /** Ids of API messages whose text arrived as stream events. */
  streamed: Set<string>;
  streamingId?: string;
  tools: Set<string>;
  /** What each main-loop message of this turn put into the chat, by its uuid, in case it is replaced. */
  shown: Map<string, { text: string; toolUseIds: string[] }>;
  /** URL elicitations that may still report completion, as `server\0id`. */
  urlRequests: Set<string>;
  /** Cost to add to this query's running total; fixed by its first non-zero total. */
  costBase?: number;
  /** The query's running total of tokens in `modelUsage`; unknown until the first result of a resumed one. */
  modelTokens?: number;
}

const noMetrics = (): SessionMetrics & { costUsd: number } => ({
  costUsd: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
});

/** All token kinds of all models, subagents and internal calls included. */
const sumModelUsage = (models: SDKResultMessage['modelUsage'] | undefined) =>
  Object.values(models ?? {}).reduce(
    (sum, m) => sum + m.inputTokens + m.outputTokens + m.cacheReadInputTokens + m.cacheCreationInputTokens,
    0,
  );

/** `claude-opus-x[1m]` and `claude-opus-x` are the same model for the panel. */
const baseModel = (model: string) => model.replace(/\[.*\]$/, '');

const importSdk = () => import('@anthropic-ai/claude-agent-sdk');
const importQuery = async () => (await importSdk()).query;

export function createAgentSession(deps: AgentSessionDeps): AgentSession {
  return new ClaudeSession(deps);
}

class ClaudeSession implements AgentSession {
  private readonly listeners = new Set<(event: AgentEvent) => void>();
  private model: ClaudeModel;
  /** Model picked inside Claude (e.g. `/model`), kept across restarts. */
  private modelOverride: string | undefined;
  private reportedModel: string | undefined;
  /** Mode in effect, as far as known. */
  private mode: PermissionMode;
  /** Mode the user picked last; a new conversation starts with it. */
  private userMode: PermissionMode;
  private sessionId: string | undefined;
  private connection: Connection | undefined;
  /** From `init`, which arrives with the first turn; kept across restarts. */
  private terminalCommands: ReadonlySet<string> = new Set();
  /** From the last MCP status, to keep configuration values out of error texts. */
  private mcpSecrets: string[] = [];
  private turn: Turn | undefined;
  /** Questions of Claude without a result yet, by tool use id. */
  private readonly questions = new Map<string, Question[]>();
  private metrics = noMetrics();
  /**
   * Set for a resumed conversation whose earlier cost is not known: `pending` until the first total
   * arrives, `lost` when Claude Code has none saved, so that no partial sum is ever shown.
   */
  private unknownCost: 'pending' | 'lost' | undefined;
  /** A resume that failed while no turn was running; the next `send` reports it. */
  private resumeLost = false;
  private disposed = false;

  constructor(private readonly deps: AgentSessionDeps) {
    this.model = deps.model;
    this.mode = this.userMode = deps.permissionMode ?? 'default';
  }

  onEvent(listener: (event: AgentEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  send(prompt: string): Promise<void> {
    if (this.disposed) return Promise.reject(new Error(DISPOSED));
    if (this.turn) return Promise.reject(new Error(BUSY));

    return new Promise<void>((resolve) => {
      const turn: Turn = { uuid: randomUUID(), interrupted: false, started: false, hasText: false, modelSwitched: false, modeSwitched: false, finish: resolve };
      this.turn = turn;
      void this.start(turn, prompt);
    });
  }

  async interrupt(): Promise<void> {
    const turn = this.turn;
    if (!turn || turn.interrupted) return;
    turn.interrupted = true;

    // Before the CLI picks the prompt up an interrupt request is lost and the
    // prompt would still run, so the process is closed instead.
    if (this.connection && turn.started) {
      try {
        await this.connection.query.interrupt();
        return;
      } catch {
        // The process cannot be told to stop: close it below.
      }
    }
    if (this.turn !== turn) return;
    this.disconnect();
    this.endTurn({ type: 'turn_end', reason: 'interrupted' });
  }

  reset(): Promise<void> {
    this.disconnect();
    this.forgetConversation();
    this.questions.clear();
    // What Claude switched to by itself does not carry over.
    this.mode = this.userMode;
    this.endTurn({ type: 'turn_end', reason: 'interrupted' });
    return Promise.resolve();
  }

  async setModel(model: ClaudeModel): Promise<void> {
    await this.connection?.query.setModel(model);
    this.model = model;
    this.modelOverride = undefined;
    this.reportedModel = undefined;
  }

  async setPermissionMode(mode: PermissionMode): Promise<PermissionMode> {
    const connection = this.connection;
    let effective = mode;
    if (connection) {
      if (this.turn) this.turn.modeSwitched = true;
      try {
        const response = await connection.query.setPermissionMode(mode);
        if (isPermissionMode(response?.mode)) effective = response.mode;
      } catch (error) {
        // A closed process refuses nothing: the next one starts with the mode.
        if (this.connection === connection) throw error;
      }
    }
    this.mode = this.userMode = effective;
    return effective;
  }

  async getUsage(): Promise<UsageInfo | undefined> {
    try {
      return await readUsage(await this.connectedQuery());
    } catch {
      return undefined;
    }
  }

  async getCommands(): Promise<SlashCommandInfo[]> {
    const query = await this.connectedQuery();
    return toCommands(await query.supportedCommands(), this.terminalCommands);
  }

  /** Sends the list again when `init` names other terminal commands than known so far. */
  private hideTerminalCommands(connection: Connection, names: string[] | undefined): void {
    if (!names || (names.length === this.terminalCommands.size && names.every((name) => this.terminalCommands.has(name)))) return;
    this.terminalCommands = new Set(names);
    void connection.query
      .supportedCommands()
      .then((commands) => {
        if (this.connection !== connection) return;
        this.emit({ type: 'commands_changed', commands: toCommands(commands, this.terminalCommands) });
      })
      .catch(() => {});
  }

  getMetrics(): SessionMetrics {
    const { costUsd, ...tokens } = this.metrics;
    return this.unknownCost ? tokens : { costUsd, ...tokens };
  }

  async listConversations(): Promise<ConversationInfo[]> {
    const list = this.deps.listSessions ?? (await importSdk()).listSessions;
    const sessions = await list({
      dir: this.deps.cwd,
      limit: MAX_LISTED,
      includeWorktrees: false,
      includeProgrammatic: true,
    });
    return sessions
      .filter((session) => !session.archived)
      .sort((a, b) => b.lastModified - a.lastModified)
      .map((session) => toConversationInfo(session, session.sessionId === this.sessionId));
  }

  async loadConversation(id: string): Promise<LoadedConversation> {
    const read = this.deps.getSessionMessages ?? (await importSdk()).getSessionMessages;
    const messages = await read(id, { dir: this.deps.cwd });
    // The SDK answers a missing transcript with nothing.
    if (!messages.length) throw new Error(NOT_STORED);
    const history = toHistory(messages);
    const tokens = historyTokens(messages);
    return { history, resume: () => this.resume(id, tokens) };
  }

  private resume(id: string, tokens: Omit<SessionMetrics, 'costUsd'>): void {
    if (this.disposed) throw new Error(DISPOSED);
    if (this.turn) throw new Error(BUSY);
    this.disconnect();
    this.forgetConversation();
    this.sessionId = id;
    this.metrics = { costUsd: 0, ...tokens };
    // No tokens means no API call, so the cost is zero for sure.
    if (Object.values(tokens).some((count) => count > 0)) this.unknownCost = 'pending';
    // What Claude switched to in the conversation left behind does not carry over.
    this.mode = this.userMode;
    this.reportedModel = undefined;
    void this.readSavedCost();
  }

  /** Claude Code knows the saved cost of a resumed conversation before the first prompt. */
  private async readSavedCost(): Promise<void> {
    if (!this.unknownCost) return;
    try {
      const query = await this.connectedQuery();
      const connection = this.connection;
      const total = await readSessionCost(query);
      // A turn started meanwhile would be part of the total; its result tells the cost.
      if (total === undefined || this.turn || this.connection !== connection) return;
      if (this.unknownCost !== 'pending') return;
      if (total > 0) {
        this.metrics.costUsd = total;
        this.unknownCost = undefined;
      } else {
        this.unknownCost = 'lost';
      }
    } catch {
      // The first result tells.
    }
  }

  private forgetConversation(): void {
    this.sessionId = undefined;
    this.metrics = noMetrics();
    this.unknownCost = undefined;
    this.resumeLost = false;
  }

  getMcpServers(): Promise<McpServer[]> {
    return this.mcpRequest(async (query) => {
      const statuses = await query.mcpServerStatus();
      this.mcpSecrets = mcpSecrets(statuses);
      return statuses.map((status) => toMcpServer(status, this.mcpSecrets));
    });
  }

  toggleMcpServer(name: string, enabled: boolean): Promise<void> {
    return this.mcpRequest((query) => query.toggleMcpServer(name, enabled));
  }

  reconnectMcpServer(name: string): Promise<void> {
    return this.mcpRequest((query) => query.reconnectMcpServer(name));
  }

  private async mcpRequest<T>(request: (query: Query) => Promise<T>): Promise<T> {
    try {
      return await request(await this.connectedQuery());
    } catch (error) {
      // The original is dropped: it could quote the configuration.
      throw new Error(redact(errorText(error), this.mcpSecrets));
    }
  }

  /** The live query, starting Claude if needed; it is the one `send` uses. */
  private async connectedQuery(): Promise<Query> {
    const query = this.deps.query ?? (await importQuery());
    if (this.disposed) throw new Error(DISPOSED);
    this.connection ??= this.connect(query);
    return this.connection.query;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    void this.reset();
    this.listeners.clear();
  }

  private async start(turn: Turn, prompt: string): Promise<void> {
    try {
      if (this.resumeLost) {
        this.resumeLost = false;
        this.endTurn({ type: 'error', message: RESUME_MISSING });
        return;
      }
      if (!this.connection) {
        const query = this.deps.query ?? (await importQuery());
        // Reset or interrupted while the SDK was loading.
        if (this.turn !== turn) return;
        // getUsage() may have connected in the meantime.
        this.connection ??= this.connect(query);
      }
      this.connection.lastTurnFailed = false;
      this.connection.shown.clear();
      this.connection.input.push({
        type: 'user',
        message: { role: 'user', content: prompt },
        parent_tool_use_id: null,
        uuid: turn.uuid,
      });
    } catch (error) {
      if (this.turn !== turn) return;
      this.disconnect();
      this.endTurn({ type: 'error', message: withDetail(START_FAILED, errorText(error)) });
    }
  }

  private connect(query: typeof sdkQuery): Connection {
    const input = new InputQueue<SDKUserMessage>();
    const abort = new AbortController();
    const resume = this.sessionId;
    const onModelSwitch: HookCallback = async (hook) => {
      // `auto` covers passing switches, such as haiku planning with sonnet. A lasting one shows up in `init`.
      if (hook.hook_event_name === 'PostModelSwitch' && hook.source !== 'auto' && !abort.signal.aborted) {
        if (this.turn) this.turn.modelSwitched = true;
        if (hook.source === 'sdk' || hook.source === 'resume') {
          this.reportedModel = baseModel(hook.to_model);
        } else {
          this.reportModel(hook.to_model);
        }
      }
      return {};
    };
    const urlRequests = new Set<string>();
    const options: Options = {
      cwd: this.deps.cwd,
      model: this.modelOverride ?? this.model,
      includePartialMessages: true,
      permissionMode: this.mode,
      settingSources: ['user', 'project', 'local'],
      systemPrompt: { type: 'preset', preset: 'claude_code', append: PANEL_PROMPT },
      tools: { type: 'preset', preset: 'claude_code' },
      env: buildAgentEnv(this.deps.env ?? process.env),
      canUseTool: createCanUseTool(this.deps.broker, abort.signal),
      // Without it the SDK declines every request of an MCP server for user input.
      onElicitation: createOnElicitation(this.deps.broker, abort.signal, (key) => urlRequests.add(key)),
      // Without it Claude writes no previews. The card shows them as plain text.
      toolConfig: { askUserQuestion: { previewFormat: 'markdown' } },
      hooks: { PostModelSwitch: [{ hooks: [onModelSwitch] }] },
      ...(resume ? { resume } : {}),
      ...(this.deps.pathToClaudeCodeExecutable
        ? { pathToClaudeCodeExecutable: this.deps.pathToClaudeCodeExecutable }
        : {}),
    };
    const connection: Connection = {
      query: query({ prompt: input, options }),
      input,
      abort,
      resumed: resume !== undefined,
      initialized: false,
      lastTurnFailed: false,
      streamed: new Set(),
      tools: new Set(),
      shown: new Map(),
      urlRequests,
      // A new conversation has used nothing yet.
      ...(resume === undefined ? { modelTokens: 0 } : {}),
    };
    void this.pump(connection);
    return connection;
  }

  private disconnect(): void {
    const connection = this.connection;
    if (!connection) return;
    this.connection = undefined;
    connection.abort.abort();
    connection.input.close();
    try {
      connection.query.close();
    } catch {
      // Already gone.
    }
  }

  private async pump(connection: Connection): Promise<void> {
    let failure: string | undefined;
    try {
      for await (const message of connection.query) {
        if (this.connection !== connection) return;
        if (this.turn) this.turn.started = true;
        this.handle(connection, message);
      }
    } catch (error) {
      failure = errorText(error);
    }
    // Closed on purpose: nothing to report.
    if (this.connection !== connection) return;
    this.disconnect();
    // A session that cannot be resumed must not be retried forever. A process that dies while idle
    // proves nothing: the next turn tries again.
    if (connection.resumed && !connection.initialized) {
      if (this.turn) this.sessionId = undefined;
      else return;
    }

    if (this.turn) {
      this.endTurn(
        this.turn.interrupted
          ? { type: 'turn_end', reason: 'interrupted' }
          : { type: 'error', message: this.turn.error ?? withDetail(PROCESS_DIED, failure) },
      );
    } else if (!connection.lastTurnFailed) {
      // After a failed turn the exit is already explained by its error.
      this.emit({ type: 'error', message: withDetail(PROCESS_DIED, failure) });
    }
  }

  private handle(connection: Connection, message: SDKMessage): void {
    switch (message.type) {
      case 'stream_event':
        this.handleStream(connection, message);
        break;
      case 'assistant':
        this.handleAssistant(connection, message);
        break;
      case 'user':
        this.handleUser(connection, message);
        break;
      case 'result':
        this.handleResult(connection, message);
        break;
      case 'conversation_reset':
        // The next `init` brings the new session id.
        this.forgetConversation();
        // The SDK's running totals start over too.
        connection.costBase = undefined;
        connection.modelTokens = 0;
        this.emit({ type: 'conversation_reset' });
        break;
      case 'system':
        if (message.subtype === 'init') {
          connection.initialized = true;
          this.sessionId = message.session_id;
          this.deps.onSessionId?.(message.session_id);
          if (!this.turn?.modelSwitched) this.reportModel(message.model);
          if (!this.turn?.modeSwitched) this.reportMode(message.permissionMode);
          this.hideTerminalCommands(connection, message.terminal_slash_commands);
        } else if (message.subtype === 'commands_changed') {
          this.emit({ type: 'commands_changed', commands: toCommands(message.commands, this.terminalCommands) });
        } else if (message.subtype === 'status') {
          this.reportMode(message.permissionMode);
          if (message.compact_result === 'failed') {
            this.emitText(`\n\n${withDetail('Nie udało się skompaktować rozmowy.', message.compact_error)}\n\n`);
          }
        } else if (message.subtype === 'compact_boundary') {
          // `/compact` returns nothing else, so without this it seems to do nothing.
          const { trigger, pre_tokens: before, post_tokens: after } = message.compact_metadata;
          const done = trigger === 'auto' ? 'Automatycznie skompaktowano rozmowę' : 'Skompaktowano rozmowę';
          const size = after === undefined ? `${before}` : `${before} → ${after}`;
          this.emitText(`\n\n${done} (${size} tokenów).\n\n`);
        } else if (message.subtype === 'model_refusal_fallback') {
          this.retract(connection, message.retracted_message_uuids);
          // `local`: only a subagent or side question fell back. Absent means the session.
          if (message.scope !== 'local') this.reportModel(message.fallback_model);
          this.emit({ type: 'note', text: refusalNote(message) });
        } else if (message.subtype === 'model_refusal_no_fallback') {
          this.emit({ type: 'note', text: refusalNote(message) });
        } else if (message.subtype === 'elicitation_complete') {
          const { mcp_server_name: server, elicitation_id: id } = message;
          // Unknown and repeated ids are ignored, as the MCP specification asks.
          if (connection.urlRequests.delete(`${server}\0${id}`)) {
            this.emit({ type: 'note', text: `Serwer „${server}” potwierdził zakończenie operacji w przeglądarce.` });
          }
        } else if (message.subtype === 'local_command_output') {
          this.emitText(message.content);
        }
        break;
      default:
        break;
    }
  }

  private handleStream(connection: Connection, message: SDKPartialAssistantMessage): void {
    if (message.parent_tool_use_id !== null) return;
    const { event } = message;
    if (event.type === 'message_start') {
      connection.streamingId = event.message.id;
    } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      if (connection.streamingId) connection.streamed.add(connection.streamingId);
      this.emitText(event.delta.text);
    }
  }

  private handleAssistant(connection: Connection, message: SDKAssistantMessage): void {
    const main = message.parent_tool_use_id === null;
    const { id, content } = message.message;
    const text = content.map((block) => (block.type === 'text' ? block.text : '')).join('');

    this.retract(connection, message.supersedes);
    if (main && message.error) {
      if (this.turn) this.turn.error = assistantErrorMessage(message.error, text);
      else this.emit({ type: 'error', message: assistantErrorMessage(message.error, text) });
      return;
    }
    // A normal reply after an error means the CLI recovered.
    if (main && this.turn) this.turn.error = undefined;
    if (main && !connection.streamed.has(id)) this.emitText(text);
    if (main) {
      const toolUseIds = content.flatMap((block) => (block.type === 'tool_use' ? [block.id] : []));
      connection.shown.set(message.uuid, { text, toolUseIds });
    }

    for (const block of content) {
      if (block.type !== 'tool_use' || connection.tools.has(block.id)) continue;
      connection.tools.add(block.id);
      const questions = block.name === QUESTION_TOOL ? parseQuestions(block.input) : undefined;
      if (questions) {
        this.questions.set(block.id, questions);
        continue;
      }
      this.emit({
        type: 'tool_start',
        toolUseId: block.id,
        toolName: block.name,
        input: (block.input ?? {}) as Record<string, unknown>,
      });
    }
  }

  /** Removes what the named messages put into the chat. Naming one again does nothing. */
  private retract(connection: Connection, uuids: readonly string[] | undefined): void {
    for (const uuid of uuids ?? []) {
      const shown = connection.shown.get(uuid);
      if (!shown) continue;
      connection.shown.delete(uuid);
      for (const id of shown.toolUseIds) this.questions.delete(id);
      if (shown.text || shown.toolUseIds.length) this.emit({ type: 'retract', ...shown });
    }
  }

  private handleUser(connection: Connection, message: Extract<SDKMessage, { type: 'user' }>): void {
    if ('isReplay' in message && message.isReplay) return;
    const { content } = message.message;
    if (typeof content === 'string') return;
    if (message.uuid && message.parent_tool_use_id === null) {
      const toolUseIds = content.flatMap((block) => (block.type === 'tool_result' ? [block.tool_use_id] : []));
      connection.shown.set(message.uuid, { text: '', toolUseIds });
    }
    for (const block of content) {
      if (block.type !== 'tool_result') continue;
      const toolUseId = block.tool_use_id;
      const isError = block.is_error === true;
      const questions = this.questions.get(toolUseId);
      if (!questions) {
        this.emit({ type: 'tool_end', toolUseId, isError });
        continue;
      }
      this.questions.delete(toolUseId);
      const result = { content: block.content, isError, structured: message.tool_use_result };
      this.emit({ type: 'question', toolUseId, record: questionRecord(questions, result) });
    }
  }

  /** The transcript is gone: Claude Code says so at once, also before any prompt, and exits. */
  private resumeFailed(connection: Connection, result: SDKResultMessage): boolean {
    if (!connection.resumed || connection.initialized || result.subtype === 'success') return false;
    if (!result.errors?.some((error) => error.includes('No conversation found'))) return false;
    this.disconnect();
    const running = this.turn !== undefined;
    this.forgetConversation();
    if (running) this.endTurn({ type: 'error', message: RESUME_MISSING });
    else this.resumeLost = true;
    return true;
  }

  /** Adds a result to the session totals and returns what it added; undefined when no tokens. */
  private record(connection: Connection, result: SDKResultMessage): TurnUsage | undefined {
    const { usage, total_cost_usd: total } = result;
    const metrics = this.metrics;
    // `usage` covers one turn.
    const turn: TurnUsage = {
      inputTokens: usage?.input_tokens ?? 0,
      outputTokens: usage?.output_tokens ?? 0,
      cacheReadTokens: usage?.cache_read_input_tokens ?? 0,
      cacheCreationTokens: usage?.cache_creation_input_tokens ?? 0,
    };
    const main = turn.inputTokens + turn.outputTokens + turn.cacheReadTokens + turn.cacheCreationTokens;
    metrics.inputTokens += turn.inputTokens;
    metrics.outputTokens += turn.outputTokens;
    metrics.cacheReadTokens += turn.cacheReadTokens;
    metrics.cacheCreationTokens += turn.cacheCreationTokens;

    const all = sumModelUsage(result.modelUsage);
    // Zero is a result without the totals, not a reset.
    if (all) {
      const other = connection.modelTokens === undefined ? 0 : all - connection.modelTokens - main;
      if (other > 0) turn.otherTokens = other;
      connection.modelTokens = all;
    }

    // The cost is the query's running total. Crash results may carry zero.
    if (total && this.unknownCost !== 'lost') {
      // The first total of an unknown cost holds the earlier turns too.
      const known = !this.unknownCost;
      if (this.unknownCost) {
        this.unknownCost = undefined;
        connection.costBase = 0;
      }
      // A resumed query continues from the saved total when it has one, else it starts from zero.
      connection.costBase ??= connection.resumed && total >= metrics.costUsd ? 0 : metrics.costUsd;
      const before = metrics.costUsd;
      metrics.costUsd = connection.costBase + total;
      if (known && metrics.costUsd > before) turn.costUsd = metrics.costUsd - before;
    }
    return main || turn.otherTokens ? turn : undefined;
  }

  private handleResult(connection: Connection, result: SDKResultMessage): void {
    if (this.resumeFailed(connection, result)) return;
    const used = this.record(connection, result);
    const extra = used ? { usage: used } : {};
    const turn = this.turn;
    if (!turn) return;
    // A turn the CLI started by itself (e.g. a background task notification).
    const background = result.origin !== undefined && result.origin.kind !== 'human';
    if (background && !result.user_message_uuids?.includes(turn.uuid)) return;

    const aborted =
      result.terminal_reason === 'aborted_streaming' || result.terminal_reason === 'aborted_tools';
    if (turn.interrupted || aborted) {
      this.endTurn({ type: 'turn_end', reason: 'interrupted', ...extra });
    } else if (result.subtype !== 'success' || result.is_error) {
      connection.lastTurnFailed = true;
      this.endTurn({ type: 'error', message: turn.error ?? resultErrorMessage(result), ...extra });
    } else {
      // Some local commands report their output only in the result.
      if (!turn.hasText) this.emitText(result.result);
      this.endTurn({ type: 'turn_end', reason: 'completed', ...extra });
    }
  }

  private reportModel(model: string): void {
    const next = baseModel(model);
    if (next === this.reportedModel) return;
    // The first report only confirms the model that was asked for.
    const expected = this.modelOverride ?? this.model;
    const baseline = this.reportedModel === undefined && next.includes(baseModel(expected));
    this.reportedModel = next;
    if (baseline) return;
    this.modelOverride = model;
    this.emit({ type: 'model_changed', model });
  }

  private reportMode(reported: SdkPermissionMode | undefined): void {
    if (!reported) return;
    let mode: PermissionMode = 'default';
    if (isPermissionMode(reported)) {
      mode = reported;
    } else {
      // `dontAsk` and `bypassPermissions` cannot be shown truthfully, so Claude is put back to asking.
      void this.connection?.query.setPermissionMode('default').catch(() => {});
    }
    if (mode === this.mode) return;
    this.mode = mode;
    this.emit({ type: 'permission_mode_changed', mode });
  }

  private emitText(text: string): void {
    if (!text) return;
    if (this.turn) this.turn.hasText = true;
    this.emit({ type: 'text_delta', text });
  }

  private endTurn(event: AgentEvent): void {
    const turn = this.turn;
    if (!turn) return;
    this.turn = undefined;
    // Interrupted or failed before the result: the chat still keeps what was asked.
    for (const [toolUseId, questions] of this.questions) {
      this.emit({ type: 'question', toolUseId, record: questionRecord(questions) });
    }
    this.questions.clear();
    this.emit(event);
    turn.finish();
  }

  private emit(event: AgentEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (error) {
        // A faulty listener must not stop the message loop.
        console.error(error);
      }
    }
  }
}
