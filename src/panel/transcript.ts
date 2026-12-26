import type { HostMessage } from '../types';

export const MAX_ENTRIES = 500;
export const MAX_CHARS = 2_000_000;

interface Entry {
  message: HostMessage;
  size: number;
}

/** Bounded history of the chat log, replayed when the view is recreated. */
export class Transcript {
  private entries: Entry[] = [];
  private chars = 0;

  add(message: HostMessage): void {
    if (message.type === 'agent_event' && message.event.type === 'retract') {
      this.retract(message.event.text, new Set(message.event.toolUseIds));
      return;
    }
    // The metrics card does not end a streaming answer, so deltas merge past it.
    let index = this.entries.length - 1;
    while (this.entries[index]?.message.type === 'session_metrics') index--;
    const last = this.entries[index];
    // Streaming deltas are merged, so one answer takes one entry.
    if (
      last &&
      message.type === 'agent_event' &&
      message.event.type === 'text_delta' &&
      last.message.type === 'agent_event' &&
      last.message.event.type === 'text_delta'
    ) {
      const added = message.event.text.length;
      last.message = {
        type: 'agent_event',
        event: { type: 'text_delta', text: last.message.event.text + message.event.text },
      };
      last.size += added;
      this.chars += added;
    } else {
      const size = JSON.stringify(message).length;
      this.entries.push({ message, size });
      this.chars += size;
    }
    // The newest entry is always kept, however large.
    while (this.entries.length > 1 && (this.entries.length > MAX_ENTRIES || this.chars > MAX_CHARS)) {
      this.chars -= this.entries.shift()?.size ?? 0;
    }
  }

  /** Drops replaced tool rows, and the last occurrence of replaced answer text. */
  private retract(text: string, toolUseIds: Set<string>): void {
    this.entries = this.entries.filter(({ message, size }) => {
      const gone =
        message.type === 'agent_event' && 'toolUseId' in message.event && toolUseIds.has(message.event.toolUseId);
      if (gone) this.chars -= size;
      return !gone;
    });
    if (!text) return;
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i]!;
      const { message } = entry;
      if (message.type !== 'agent_event' || message.event.type !== 'text_delta') continue;
      const at = message.event.text.lastIndexOf(text);
      if (at < 0) continue;
      const rest = message.event.text.slice(0, at) + message.event.text.slice(at + text.length);
      entry.message = { type: 'agent_event', event: { type: 'text_delta', text: rest } };
      entry.size -= text.length;
      this.chars -= text.length;
      if (!rest) {
        this.chars -= entry.size;
        this.entries.splice(i, 1);
      }
      return;
    }
  }

  messages(): HostMessage[] {
    return this.entries.map((entry) => entry.message);
  }

  clear(): void {
    this.entries = [];
    this.chars = 0;
  }
}
