export type ClaudeModel = 'sonnet' | 'opus' | 'haiku';

/** The subset of the SDK's permission modes that the panel offers. */
export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto';

/** A slash command of Claude, a skill or a plugin, without the leading slash. */
export interface SlashCommandInfo {
  name: string;
  description: string;
  argumentHint: string;
  aliases?: string[];
}

/** What one turn used, from its `result` message. */
export interface TurnUsage {
  /** The main conversation only, as in `SessionMetrics`. */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  /** Estimate, including subagents. Absent when not known. */
  costUsd?: number;
  /** Tokens of all kinds of subagents and internal calls. Absent when none or not known. */
  otherTokens?: number;
}

export interface QuestionOption {
  label: string;
  description: string;
  preview?: string;
}

/** One question of the `AskUserQuestion` tool, validated. Its texts are model output. */
export interface Question {
  question: string;
  header: string;
  options: QuestionOption[];
  multiSelect: boolean;
}

/** What the user has chosen for one question in the card. */
export interface QuestionAnswer {
  /** Labels of options, as Claude wrote them. */
  selected: string[];
  /** Whether "Inna odpowiedź" is chosen, and what its field holds. */
  other: boolean;
  text: string;
}

/** A question that has ended, as the chat keeps it. */
export interface QuestionRecord {
  status: 'answered' | 'skipped' | 'unanswered';
  /** `answer` is absent without an answer, or when it cannot be read. */
  items: { header: string; question: string; answer?: string }[];
}

/** One field of a form that an MCP server asks for. Its texts come from the server. */
export interface ElicitationField {
  name: string;
  title: string;
  description?: string;
  required: boolean;
  kind: 'string' | 'number' | 'integer' | 'boolean' | 'choice' | 'multi';
  format?: 'email' | 'uri' | 'date' | 'date-time';
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  /** For `choice` and `multi`. */
  options?: { value: string; label: string }[];
  default?: ElicitationValue;
}

/** A value of the content sent to an MCP server. */
export type ElicitationValue = string | number | boolean | string[];

/** What the form holds: the text of a field, a checkbox, or the chosen values. */
export type ElicitationDraft = Record<string, string | boolean | string[]>;

/** A URL that may be opened; `href` is `scheme` + `host` + `rest`. */
export interface ExternalLink {
  href: string;
  scheme: string;
  host: string;
  rest: string;
  punycode: boolean;
}

/**
 * A request of an MCP server for user input. A form without `fields` has a schema that cannot be
 * shown; a URL without `link` may not be opened.
 */
export type Elicitation = {
  id: string;
  server: string;
  message: string;
  title?: string;
  displayName?: string;
  description?: string;
} & ({ mode: 'form'; fields?: ElicitationField[] } | { mode: 'url'; url: string; link?: ExternalLink });

/** The MCP `ElicitResult`. */
export type ElicitationReply =
  | { action: 'accept'; content?: Record<string, ElicitationValue> }
  | { action: 'decline' }
  | { action: 'cancel' };

export type AgentEvent =
  | { type: 'text_delta'; text: string }
  /** A remark in the chat log, such as a refusal of a model. */
  | { type: 'note'; text: string }
  /** Takes back answer text and tool rows that a later message replaces. */
  | { type: 'retract'; text: string; toolUseIds: string[] }
  /** Instead of `tool_start` and `tool_end` for a well-formed `AskUserQuestion` call. */
  | { type: 'question'; toolUseId: string; record: QuestionRecord }
  | { type: 'tool_start'; toolUseId: string; toolName: string; input: Record<string, unknown> }
  | { type: 'tool_end'; toolUseId: string; isError: boolean }
  /** The conversation was cleared, for example by `/clear`. */
  | { type: 'conversation_reset' }
  /** `model` is the full model id reported by the SDK, for example after `/model`. */
  | { type: 'model_changed'; model: string }
  /** Claude changed the permission mode, for example after a plan was approved. */
  | { type: 'permission_mode_changed'; mode: PermissionMode }
  /** Replaces the list of `getCommands`. */
  | { type: 'commands_changed'; commands: SlashCommandInfo[] }
  | { type: 'turn_end'; reason: 'completed' | 'interrupted'; usage?: TurnUsage }
  | { type: 'error'; message: string; usage?: TurnUsage };

export interface UsageWindow {
  /** 0-100. */
  percent: number;
  /** ISO 8601. */
  resetsAt?: string;
}

/** Plan limits of the Claude subscription, as shown by `/usage`. */
export interface UsageInfo {
  /** The 5-hour window. */
  session: UsageWindow;
  week?: UsageWindow;
}

/** Totals of the conversation, as reported by the SDK's `result` messages. */
export interface SessionMetrics {
  /** Estimate, not a billing statement. Absent while the earlier cost of a resumed conversation is not known. */
  costUsd?: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
}

export type McpStatus = 'connected' | 'pending' | 'disabled' | 'needs-auth' | 'failed';

/** An MCP server without its configuration, which can hold secrets. */
export interface McpServer {
  name: string;
  status: McpStatus;
  /** Where it is configured, e.g. `project`, `user` or `claudeai`. */
  scope?: string;
  /** Only when connected. */
  toolCount?: number;
  error?: string;
}

/** An earlier conversation of the workspace folder. */
export interface ConversationInfo {
  id: string;
  title: string;
  firstPrompt?: string;
  /** Milliseconds since the epoch. */
  updatedAt: number;
  gitBranch?: string;
  /** The conversation that the next message continues. */
  current?: boolean;
}

/** One entry of a stored conversation, oldest first. */
export type HistoryItem =
  | { type: 'user'; text: string }
  | { type: 'text'; text: string }
  /** `isError` is absent when no result was stored. */
  | { type: 'tool'; toolUseId: string; toolName: string; input: Record<string, unknown>; isError?: boolean }
  | { type: 'question'; toolUseId: string; record: QuestionRecord }
  | { type: 'interrupted' };

export interface LoadedConversation {
  history: HistoryItem[];
  /** Makes the next `send` continue this conversation. Until then nothing has changed. */
  resume(): void;
}

export interface PermissionRequest {
  id: string;
  toolName: string;
  input: Record<string, unknown>;
  title?: string;
  description?: string;
  canAlwaysAllow: boolean;
  defaultToNo: boolean;
  /** Set for a well-formed `AskUserQuestion` call, which gets a question card instead. */
  questions?: Question[];
}

export type PermissionDecision = 'allow' | 'allow_always' | 'deny';

/**
 * The reply to a request. A question is answered with one text per question, or skipped;
 * `deny` then means that it was cancelled.
 */
export type PermissionReply = PermissionDecision | 'skip' | { answers: string[] };

/** Implemented by the panel, called by the agent from `canUseTool`. */
export interface PermissionBroker {
  /** Resolves to `deny` when the signal aborts. */
  request(request: PermissionRequest, signal: AbortSignal): Promise<PermissionReply>;
  /** Input for an MCP server; `cancel` when the signal aborts. Without it such requests are declined. */
  elicit?(request: Elicitation, signal: AbortSignal): Promise<ElicitationReply>;
}

export interface AgentSession {
  /** Runs one turn. Output arrives through `onEvent`, ending with `turn_end` or `error`. */
  send(prompt: string): Promise<void>;
  interrupt(): Promise<void>;
  /** Drops the conversation; the next `send` starts a new one. */
  reset(): Promise<void>;
  setModel(model: ClaudeModel): Promise<void>;
  /** Resolves with the mode now in effect. Rejects when refused; the old mode then stays. */
  setPermissionMode(mode: PermissionMode): Promise<PermissionMode>;
  /** Starts Claude if needed. Never rejects; undefined when the limits are not known. */
  getUsage(): Promise<UsageInfo | undefined>;
  /** Starts Claude if needed; uses no quota. Rejects when the list cannot be read. */
  getCommands(): Promise<SlashCommandInfo[]>;
  /** Newest first. Does not start Claude. */
  listConversations(): Promise<ConversationInfo[]>;
  /** Reads a stored conversation; rejects when it cannot be read. Does not start Claude. */
  loadConversation(id: string): Promise<LoadedConversation>;
  /** Starts Claude if needed. */
  getMcpServers(): Promise<McpServer[]>;
  toggleMcpServer(name: string, enabled: boolean): Promise<void>;
  reconnectMcpServer(name: string): Promise<void>;
  /** A copy. Does not start Claude. */
  getMetrics(): SessionMetrics;
  onEvent(listener: (event: AgentEvent) => void): () => void;
  dispose(): void;
}
