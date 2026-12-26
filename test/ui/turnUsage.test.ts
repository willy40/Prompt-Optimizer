import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { historyMessages } from '../../src/panel/history';
import { Transcript } from '../../src/panel/transcript';
import { formatTurnUsage } from '../../src/webview/metrics';

const usage = { inputTokens: 2, outputTokens: 142, cacheReadTokens: 33953, cacheCreationTokens: 1208 };
const plain = (text: string) => text.replace(/\s/g, ' ');

describe('the usage line', () => {
  it('formats like the metrics card', () => {
    assert.equal(
      plain(formatTurnUsage({ ...usage, costUsd: 0.00456, otherTokens: 12400 })),
      'Wejście 2 · Wyjście 142 · Cache odczyt 33 953 · Cache zapis 1208 · $0.0046 · subagenci i inne: 12 400',
    );
    assert.equal(plain(formatTurnUsage(usage)), 'Wejście 2 · Wyjście 142 · Cache odczyt 33 953 · Cache zapis 1208');
  });

  it('wraps only between its parts', () => {
    assert.equal(formatTurnUsage(usage).split(' ').length, 4);
  });

  it('is replayed with the log, after a /cost card too', () => {
    const transcript = new Transcript();
    const end = { type: 'agent_event' as const, event: { type: 'turn_end' as const, reason: 'completed' as const, usage } };
    transcript.add({ type: 'agent_event', event: { type: 'text_delta', text: 'a' } });
    transcript.add({ type: 'session_metrics', command: '/cost', metrics: { ...usage, costUsd: 0 } });
    transcript.add(end);
    assert.deepEqual(transcript.messages().at(-1), end);
  });

  it('is not made up for a stored conversation', () => {
    const messages = historyMessages([{ type: 'user', text: 'q' }, { type: 'text', text: 'a' }]);
    assert.ok(!JSON.stringify(messages).includes('usage'));
  });
});
