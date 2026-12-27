import type {
  AgentEvent,
  ClaudeModel,
  ConversationInfo,
  Elicitation,
  ElicitationDraft,
  McpServer,
  PermissionDecision,
  PermissionMode,
  PermissionRequest,
  QuestionAnswer,
  SessionMetrics,
  SlashCommandInfo,
  UsageInfo,
} from './agent';

export type Phase = 'idle' | 'optimizing' | 'awaiting_preview' | 'running';

/** What the editor shows when a message is submitted. */
export interface EditorContext {
  path: string;
  /** Selected lines, counted from 1. Absent when nothing is selected. */
  lines?: { start: number; end: number };
  /** Selected text. Absent when nothing is selected or the selection is too long to inline. */
  text?: string;
}

export interface PanelState {
  phase: Phase;
  model: ClaudeModel;
  permissionMode: PermissionMode;
  optimizerEnabled: boolean;
  contextEnabled: boolean;
}

/** The `/mcp` card. */
export interface McpCard {
  /** Absent until the first read. */
  servers?: (McpServer & { actionError?: string })[];
  busy: boolean;
  error?: string;
}

/** The `/resume` card. */
export interface SessionsCard {
  /** Absent until the first read. */
  items?: ConversationInfo[];
  busy: boolean;
  error?: string;
  /** Text of the search field. */
  query: string;
  /** Set once, on the command that opened the card: the search field takes `query` and the focus. */
  focus?: boolean;
}

/** Text of the preview editor, kept for the case the view is replaced. */
export interface PreviewText {
  id: string;
  text: string;
}

/** Extension host -> webview. */
export type HostMessage =
  | { type: 'state'; state: PanelState }
  | { type: 'user_message'; sent: string; original?: string; context?: string }
  | { type: 'preview'; id: string; original: string; optimized: string }
  | { type: 'optimize_failed'; id: string; original: string; error: string }
  | { type: 'agent_event'; event: AgentEvent }
  /** `draft` holds the choices made so far in a question card, for a new view. */
  | { type: 'permission_request'; request: PermissionRequest; draft?: QuestionAnswer[] }
  /** A form or URL card of an MCP server. `permission_closed` closes it too. */
  | { type: 'elicitation_request'; request: Elicitation; draft?: ElicitationDraft; error?: string }
  | { type: 'permission_closed'; id: string }
  /** For an approval card of a file change: whether it can be shown as a diff, and a remark. */
  | { type: 'permission_diff'; id: string; available: boolean; note?: string }
  | { type: 'usage'; usage: UsageInfo }
  /** Answer to `/cost` or `/usage`, with the command as typed. It does not end a streaming answer. */
  | { type: 'session_metrics'; command: string; metrics: SessionMetrics }
  /** Absent `card` closes it. */
  | { type: 'mcp'; card?: McpCard }
  /** Absent `card` closes it. */
  | { type: 'sessions'; card?: SessionsCard }
  /** A remark in the chat log. */
  | { type: 'note'; text: string }
  /** Label of the current editor context; absent when there is none. */
  | { type: 'editor_context'; label?: string }
  /**
   * What the user was typing, for a new view; it wins over the view's own saved state.
   * `submitted` is the message being optimized, which Stop puts back into the input.
   */
  | { type: 'draft'; draft: string; preview?: PreviewText; submitted?: string }
  | { type: 'conversation_reset' }
  /** Claude's slash commands for the suggestions; replaces the earlier list. */
  | { type: 'commands'; commands: SlashCommandInfo[] }
  /** Answer to `file_search` with the same `id`: paths relative to the workspace, with `/`. */
  | { type: 'file_results'; id: number; files: string[] }
  /** The optimizer presets of the workspace; replaces the earlier list. Absent `selected` is the default one. */
  | { type: 'presets'; names: string[]; selected?: string };

export type PreviewDecision =
  /** `text` is the rewritten prompt, possibly edited by the user. */
  | { action: 'send'; text: string }
  | { action: 'send_original' }
  | { action: 'cancel' };

/** Webview -> extension host. */
export type WebviewMessage =
  /** `draft` is what the view saved itself; used only when the host knows none. */
  | { type: 'ready'; draft?: string }
  /** Sent on every change, because a closing window can no longer be asked. */
  | { type: 'draft'; draft: string; preview?: PreviewText }
  | { type: 'open_in_window' }
  /** The two buttons of the sidebar placeholder; `attach_back` also in the window's toolbar. */
  | { type: 'show_window' }
  | { type: 'attach_back' }
  | { type: 'submit'; text: string }
  | { type: 'preview_decision'; id: string; decision: PreviewDecision }
  | { type: 'permission_decision'; id: string; decision: PermissionDecision }
  /** "Pokaż diff" of an approval card. */
  | { type: 'show_diff'; id: string }
  /** The question card: sent, skipped, or changed (kept for a new view). */
  | { type: 'question_answer'; id: string; answers: QuestionAnswer[] }
  | { type: 'question_skip'; id: string }
  | { type: 'question_draft'; id: string; answers: QuestionAnswer[] }
  /** The cards of an MCP server: form sent or changed (kept for a new view), URL opened, declined. */
  | { type: 'elicitation_submit'; id: string; values: ElicitationDraft }
  | { type: 'elicitation_draft'; id: string; values: ElicitationDraft }
  | { type: 'elicitation_open'; id: string }
  | { type: 'elicitation_decline'; id: string }
  | { type: 'stop' }
  | { type: 'new_conversation' }
  | { type: 'refresh_usage' }
  | { type: 'mcp_toggle'; name: string; enabled: boolean }
  | { type: 'mcp_reconnect'; name: string }
  | { type: 'mcp_refresh' }
  | { type: 'mcp_close' }
  | { type: 'sessions_pick'; id: string }
  | { type: 'sessions_query'; query: string }
  | { type: 'sessions_refresh' }
  | { type: 'sessions_close' }
  | { type: 'set_model'; model: ClaudeModel }
  | { type: 'set_permission_mode'; mode: PermissionMode }
  | { type: 'set_optimizer_enabled'; enabled: boolean }
  | { type: 'set_context_enabled'; enabled: boolean }
  /** The `@` picker. `fresh` when it has just opened, so the files are listed again. */
  | { type: 'file_search'; id: number; query: string; fresh: boolean }
  /** The command suggestions have just opened, so the list is read again. */
  | { type: 'commands_request' }
  /** A file reference of an answer. The path is untrusted model output. */
  | { type: 'open_file'; path: string; line?: number; endLine?: number }
  /** Text selected in an answer, to be saved in a file the user names. */
  | { type: 'save_selection'; text: string }
  /** The preset picker is about to open, so the folder is read again. */
  | { type: 'presets_request' }
  /** Absent `name` picks the default preset. */
  | { type: 'set_preset'; name?: string };
