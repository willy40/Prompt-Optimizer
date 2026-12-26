import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatUsage } from '../../src/webview/usage';

test('usage label, details and level', () => {
  const view = formatUsage({
    session: { percent: 10.7, resetsAt: '2026-12-25T23:50:00+00:00' },
    week: { percent: 2 },
  });
  assert.equal(view.label, 'Sesja: 11%');
  assert.match(view.details, /5-godzinny: 11%, reset .*\d\d:\d\d\nLimit tygodniowy: 2%\n/);
  assert.equal(view.level, 'normal');
  assert.equal(formatUsage({ session: { percent: 80 } }).level, 'warning');
  assert.equal(formatUsage({ session: { percent: 100, resetsAt: 'bad' } }).level, 'critical');
});
