import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isCostCommand } from '../../src/shared/slash';
import { formatMetrics } from '../../src/webview/metrics';

test('session metrics rows', () => {
  const rows = formatMetrics({
    costUsd: 1.23456,
    inputTokens: 0,
    outputTokens: 950,
    cacheReadTokens: 1234567,
    cacheCreationTokens: 12345,
  });
  assert.deepEqual(rows.map(([label]) => label), [
    'Szacowany koszt sesji',
    'Tokeny wejściowe (Input)',
    'Tokeny wyjściowe (Output)',
    'Tokeny z cache: Cache read',
    'Tokeny z cache: Cache creation',
  ]);
  // Polish groups with a no-break space, from five digits.
  assert.deepEqual(
    rows.map(([, value]) => value.replace(/\s/g, ' ')),
    ['$1.2346', '0', '950', '1 234 567', '12 345'],
  );
});

test('only a bare /cost or /usage is handled locally', () => {
  for (const text of ['/cost', '/usage', '/COST', ' /usage ', '/Usage\n']) assert.ok(isCostCommand(text), text);
  for (const text of ['/cost x', '/costs', '/usage:all', 'cost', 'see /cost', '/mcp']) assert.ok(!isCostCommand(text), text);
});
