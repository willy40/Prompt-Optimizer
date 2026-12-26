// Turns a stored transcript into the items the panel renders. Contents are never logged.

import type { SDKSessionInfo, SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import type { ConversationInfo, HistoryItem, Question, SessionMetrics } from '../types';
import { parseQuestions, QUESTION_TOOL, questionRecord } from './questions';

/** Fields that the SDK returns but does not declare. */
type StoredMessage = SessionMessage & {
  is_meta?: boolean;
  isCompactSummary?: boolean;
  origin?: { kind?: string };
};

interface Block {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  is_error?: boolean;
  content?: unknown;
}

interface ApiMessage {
  id?: string;
  model?: string;
  content?: string | Block[];
  usage?: Record<string, unknown>;
}

const apiMessage = (entry: SessionMessage) => (entry.message ?? {}) as ApiMessage;

const mainLoop = (entry: SessionMessage) => !entry.parent_tool_use_id && !entry.parent_agent_id;

export function toConversationInfo(session: SDKSessionInfo, current: boolean): ConversationInfo {
  // The editor context appended to a prompt, possibly cut short, is no part of a title.
  const plain = (text: string | undefined) => text?.replace(/\s*<ide_(?:opened_file|selection)>[\s\S]*$/, '').trim();
  const firstPrompt = plain(session.firstPrompt);
  return {
    id: session.sessionId,
    title: plain(session.customTitle) || plain(session.summary) || firstPrompt || 'Rozmowa bez tytułu',
    ...(firstPrompt ? { firstPrompt } : {}),
    updatedAt: session.lastModified,
    ...(session.gitBranch && session.gitBranch !== 'HEAD' ? { gitBranch: session.gitBranch } : {}),
    ...(current ? { current } : {}),
  };
}

const tag = (text: string, name: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim();

/** What the user typed, or undefined for text that Claude Code put there itself. */
function userText(raw: string): HistoryItem | undefined {
  const text = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  if (!text) return undefined;
  if (text.startsWith('[Request interrupted by user')) return { type: 'interrupted' };
  if (/^<(?:local-command-\w+|bash-stdout|bash-stderr|task-notification)>/.test(text)) return undefined;
  if (/^<command-(?:name|message|args)>/.test(text)) {
    const name = tag(text, 'command-name');
    const args = tag(text, 'command-args');
    return name ? { type: 'user', text: args ? `${name} ${args}` : name } : undefined;
  }
  const shell = /^<bash-input>/.test(text) ? tag(text, 'bash-input') : undefined;
  return { type: 'user', text: shell === undefined ? text : `! ${shell}` };
}

function userContent(content: ApiMessage['content']): string {
  if (typeof content === 'string') return content;
  const parts: string[] = [];
  for (const block of content ?? []) {
    if (block.type === 'image') parts.push('[obraz]');
    // Other IDE integrations add the context as blocks of their own.
    else if (block.type === 'text' && block.text && !/^\s*<ide_/.test(block.text)) parts.push(block.text);
  }
  return parts.join('\n');
}

export function toHistory(messages: SessionMessage[]): HistoryItem[] {
  const items: HistoryItem[] = [];
  const tools = new Map<string, Extract<HistoryItem, { type: 'tool' }>>();
  const questions = new Map<string, { asked: Question[]; item: Extract<HistoryItem, { type: 'question' }> }>();
  for (const entry of messages as StoredMessage[]) {
    if (!mainLoop(entry)) continue;
    const { content, model } = apiMessage(entry);
    if (entry.type === 'assistant' && Array.isArray(content)) {
      for (const block of content) {
        if (block.type === 'text' && block.text?.trim()) {
          // Claude Code's own filler after a local command.
          if (model === '<synthetic>' && block.text === 'No response requested.') continue;
          items.push({ type: 'text', text: block.text });
        } else if (block.type === 'tool_use' && block.id && block.name && !tools.has(block.id) && !questions.has(block.id)) {
          const asked = block.name === QUESTION_TOOL ? parseQuestions(block.input) : undefined;
          if (asked) {
            const item = { type: 'question' as const, toolUseId: block.id, record: questionRecord(asked) };
            questions.set(block.id, { asked, item });
            items.push(item);
            continue;
          }
          const tool = { type: 'tool' as const, toolUseId: block.id, toolName: block.name, input: block.input ?? {} };
          tools.set(block.id, tool);
          items.push(tool);
        }
      }
    } else if (entry.type === 'user') {
      // Results belong to their call whatever else the entry says.
      for (const block of Array.isArray(content) ? content : []) {
        if (block.type !== 'tool_result') continue;
        const isError = block.is_error === true;
        const tool = tools.get(block.tool_use_id ?? '');
        if (tool) tool.isError = isError;
        const question = questions.get(block.tool_use_id ?? '');
        if (question) question.item.record = questionRecord(question.asked, { content: block.content, isError });
      }
      if (entry.is_meta || entry.isCompactSummary) continue;
      if (entry.origin?.kind && entry.origin.kind !== 'human') continue;
      const item = userText(userContent(content));
      if (item) items.push(item);
    }
  }
  return items;
}

/** Tokens of the main loop, each API message counted once. */
export function historyTokens(messages: SessionMessage[]): Omit<SessionMetrics, 'costUsd'> {
  // One API message is stored in several entries; the last has its final usage.
  const usages = new Map<string, Record<string, unknown>>();
  for (const entry of messages) {
    const { id, usage } = apiMessage(entry);
    if (entry.type === 'assistant' && mainLoop(entry) && id && usage) usages.set(id, usage);
  }
  const sum = (key: string) =>
    [...usages.values()].reduce((total, usage) => total + (typeof usage[key] === 'number' ? usage[key] : 0), 0);
  return {
    inputTokens: sum('input_tokens'),
    outputTokens: sum('output_tokens'),
    cacheReadTokens: sum('cache_read_input_tokens'),
    cacheCreationTokens: sum('cache_creation_input_tokens'),
  };
}
