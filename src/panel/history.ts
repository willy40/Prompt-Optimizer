import type { HistoryItem, HostMessage } from '../types';
import { splitContext } from './editorContext';
import { MAX_CHARS, MAX_ENTRIES } from './transcript';

export const OMITTED_NOTE = 'Pominięto starsze wiadomości tej rozmowy.';

/** A stored conversation as the messages of the chat log, within the bounds of the transcript. */
export function historyMessages(history: HistoryItem[]): HostMessage[] {
  const messages: HostMessage[] = [];
  let text = '';
  /** Whether Claude has done anything since the last user message. */
  let answering = false;

  const flush = () => {
    if (text) messages.push({ type: 'agent_event', event: { type: 'text_delta', text } });
    text = '';
  };
  const end = (reason: 'completed' | 'interrupted') => {
    flush();
    messages.push({ type: 'agent_event', event: { type: 'turn_end', reason } });
    answering = false;
  };

  for (const item of history) {
    switch (item.type) {
      case 'user': {
        if (answering) end('completed');
        const { sent, context } = splitContext(item.text);
        messages.push({ type: 'user_message', sent, ...(context ? { context } : {}) });
        break;
      }
      case 'text':
        text += text ? `\n\n${item.text}` : item.text;
        answering = true;
        break;
      case 'tool': {
        flush();
        const { toolUseId, toolName, input, isError } = item;
        messages.push({ type: 'agent_event', event: { type: 'tool_start', toolUseId, toolName, input } });
        if (isError !== undefined) {
          messages.push({ type: 'agent_event', event: { type: 'tool_end', toolUseId, isError } });
        }
        answering = true;
        break;
      }
      case 'question': {
        flush();
        const { toolUseId, record } = item;
        messages.push({ type: 'agent_event', event: { type: 'question', toolUseId, record } });
        answering = true;
        break;
      }
      case 'interrupted':
        end('interrupted');
        break;
    }
  }
  if (answering) end('completed');
  return newest(messages);
}

function newest(messages: HostMessage[]): HostMessage[] {
  // Room is left for the note.
  let start = messages.length;
  let chars = 1000;
  while (start > 0 && messages.length - start < MAX_ENTRIES - 1) {
    chars += JSON.stringify(messages[start - 1]).length;
    if (chars > MAX_CHARS && start < messages.length) break;
    start--;
  }
  if (start === 0) return messages;
  // Better to begin with a question than in the middle of an answer.
  const question = messages.findIndex((message, index) => index >= start && message.type === 'user_message');
  return [{ type: 'note', text: OMITTED_NOTE }, ...messages.slice(question < 0 ? start : question)];
}
