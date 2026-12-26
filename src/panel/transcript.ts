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

  messages(): HostMessage[] {
    return this.entries.map((entry) => entry.message);
  }

  clear(): void {
    this.entries = [];
    this.chars = 0;
  }
}
