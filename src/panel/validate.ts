import { isPermissionMode } from '../shared/permissionModes';
import { MAX_FIELDS, MAX_OPTIONS, MAX_VALUE_LENGTH } from '../shared/elicitation';
import { MAX_ANSWER_LENGTH } from '../shared/questions';
import type {
  ClaudeModel,
  ElicitationDraft,
  PreviewDecision,
  PreviewText,
  QuestionAnswer,
  WebviewMessage,
} from '../types';

export function isClaudeModel(value: unknown): value is ClaudeModel {
  return value === 'sonnet' || value === 'opus' || value === 'haiku';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePreviewDecision(value: unknown): PreviewDecision | undefined {
  if (!isRecord(value)) return undefined;
  switch (value.action) {
    case 'send':
      return typeof value.text === 'string' ? { action: 'send', text: value.text } : undefined;
    case 'send_original':
      return { action: 'send_original' };
    case 'cancel':
      return { action: 'cancel' };
    default:
      return undefined;
  }
}

function parsePreviewText(value: unknown): PreviewText | undefined {
  if (!isRecord(value)) return undefined;
  const { id, text } = value;
  return typeof id === 'string' && typeof text === 'string' ? { id, text } : undefined;
}

/** The shape only; the labels are checked against the pending question. */
function parseAnswers(value: unknown): QuestionAnswer[] | undefined {
  if (!Array.isArray(value) || value.length > 4) return undefined;
  const answers: QuestionAnswer[] = [];
  for (const entry of value as unknown[]) {
    if (!isRecord(entry)) return undefined;
    const { selected, other, text } = entry;
    if (!Array.isArray(selected) || selected.length > 4 || !selected.every((label) => typeof label === 'string')) {
      return undefined;
    }
    if (typeof other !== 'boolean' || typeof text !== 'string' || text.length > MAX_ANSWER_LENGTH) return undefined;
    answers.push({ selected: [...(selected as string[])], other, text });
  }
  return answers;
}

/** The shape only; names and values are checked against the pending form. */
function parseDraft(value: unknown): ElicitationDraft | undefined {
  if (!isRecord(value)) return undefined;
  const entries = Object.entries(value);
  if (entries.length > MAX_FIELDS) return undefined;
  const isText = (item: unknown) => typeof item === 'string' && item.length <= MAX_VALUE_LENGTH;
  const valid = entries.every(
    ([, item]) =>
      typeof item === 'boolean' || isText(item) || (Array.isArray(item) && item.length <= MAX_OPTIONS && item.every(isText)),
  );
  return valid ? (Object.fromEntries(entries) as ElicitationDraft) : undefined;
}

/**
 * A plain local path: no UNC or device path, no URI scheme (or NTFS stream), no control characters.
 * The path comes from model output, and reaching a remote host must not be possible.
 */
export function isLocalPath(path: unknown): path is string {
  if (typeof path !== 'string' || !path.trim() || path.length > 1000) return false;
  if (/[\u0000-\u001f\u007f]/.test(path) || /^\s*[\\/]{2}/.test(path)) return false;
  return !path.replace(/^[A-Za-z]:(?=[\\/])/, '').includes(':');
}

const MAX_SAVED_LENGTH = 2_000_000;

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

/** Returns a clean copy of a well-formed webview message, otherwise undefined. */
export function parseWebviewMessage(value: unknown): WebviewMessage | undefined {
  if (!isRecord(value)) return undefined;
  switch (value.type) {
    case 'ready':
      return typeof value.draft === 'string' ? { type: 'ready', draft: value.draft } : { type: 'ready' };
    case 'draft': {
      if (typeof value.draft !== 'string') return undefined;
      const preview = parsePreviewText(value.preview);
      return { type: 'draft', draft: value.draft, ...(preview ? { preview } : {}) };
    }
    case 'open_in_window':
    case 'show_window':
    case 'attach_back':
    case 'stop':
    case 'new_conversation':
    case 'refresh_usage':
    case 'commands_request':
    case 'mcp_refresh':
    case 'mcp_close':
    case 'presets_request':
    case 'sessions_refresh':
    case 'sessions_close':
      return { type: value.type };
    case 'sessions_pick': {
      const { id } = value;
      return typeof id === 'string' && id && id.length <= 100 ? { type: 'sessions_pick', id } : undefined;
    }
    case 'sessions_query': {
      const { query } = value;
      return typeof query === 'string' && query.length <= 1000 ? { type: 'sessions_query', query } : undefined;
    }
    case 'mcp_toggle':
      return typeof value.name === 'string' && typeof value.enabled === 'boolean'
        ? { type: 'mcp_toggle', name: value.name, enabled: value.enabled }
        : undefined;
    case 'mcp_reconnect':
      return typeof value.name === 'string' ? { type: 'mcp_reconnect', name: value.name } : undefined;
    case 'submit':
      return typeof value.text === 'string' ? { type: 'submit', text: value.text } : undefined;
    case 'preview_decision': {
      const decision = parsePreviewDecision(value.decision);
      return typeof value.id === 'string' && decision
        ? { type: 'preview_decision', id: value.id, decision }
        : undefined;
    }
    case 'permission_decision': {
      const { id, decision } = value;
      if (typeof id !== 'string') return undefined;
      if (decision !== 'allow' && decision !== 'allow_always' && decision !== 'deny') return undefined;
      return { type: 'permission_decision', id, decision };
    }
    case 'question_answer':
    case 'question_draft': {
      const answers = parseAnswers(value.answers);
      return typeof value.id === 'string' && answers ? { type: value.type, id: value.id, answers } : undefined;
    }
    case 'show_diff':
      return typeof value.id === 'string' ? { type: 'show_diff', id: value.id } : undefined;
    case 'question_skip':
      return typeof value.id === 'string' ? { type: 'question_skip', id: value.id } : undefined;
    case 'elicitation_submit':
    case 'elicitation_draft': {
      const values = parseDraft(value.values);
      return typeof value.id === 'string' && values ? { type: value.type, id: value.id, values } : undefined;
    }
    case 'elicitation_open':
    case 'elicitation_decline':
      return typeof value.id === 'string' ? { type: value.type, id: value.id } : undefined;
    case 'set_model':
      return isClaudeModel(value.model) ? { type: 'set_model', model: value.model } : undefined;
    case 'set_permission_mode':
      return isPermissionMode(value.mode) ? { type: 'set_permission_mode', mode: value.mode } : undefined;
    case 'set_optimizer_enabled':
    case 'set_context_enabled':
      return typeof value.enabled === 'boolean'
        ? { type: value.type, enabled: value.enabled }
        : undefined;
    case 'file_search': {
      const { id, query, fresh } = value;
      return isCount(id) && typeof query === 'string' && query.length <= 1000 && typeof fresh === 'boolean'
        ? { type: 'file_search', id, query, fresh }
        : undefined;
    }
    case 'save_selection': {
      const { text } = value;
      return typeof text === 'string' && text.trim() && text.length <= MAX_SAVED_LENGTH
        ? { type: 'save_selection', text }
        : undefined;
    }
    case 'set_preset': {
      const { name } = value;
      if (name === undefined) return { type: 'set_preset' };
      return typeof name === 'string' && name && name.length <= 255 ? { type: 'set_preset', name } : undefined;
    }
    case 'open_file': {
      const { path, line, endLine } = value;
      if (!isLocalPath(path)) return undefined;
      if (line !== undefined && !isCount(line)) return undefined;
      if (endLine !== undefined && !isCount(endLine)) return undefined;
      return { type: 'open_file', path, ...(line ? { line } : {}), ...(line && endLine ? { endLine } : {}) };
    }
    default:
      return undefined;
  }
}
