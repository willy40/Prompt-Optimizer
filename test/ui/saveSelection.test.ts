import { noFiles } from './noFiles';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ChatController, type ChatControllerDeps } from '../../src/panel/controller';
import { parseWebviewMessage } from '../../src/panel/validate';
import type { AgentSession, HostMessage } from '../../src/types';

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function setup(saveText?: ChatControllerDeps['saveText']) {
  const controller = new ChatController({
    files: noFiles,
    optimizer: { optimize: async () => ({ kind: 'skipped', reason: 'short' }) },
    createSession: () => ({}) as AgentSession,
    ...(saveText ? { saveText } : {}),
    initialModel: 'haiku',
    getAutoSend: () => false,
    getOptimizerEnabled: () => true,
    setOptimizerEnabled: async () => {},
    getEditorContext: () => undefined,
    getContextEnabled: () => false,
    setContextEnabled: async () => {},
  });
  const messages: HostMessage[] = [];
  controller.attach((message) => messages.push(message));
  const save = (text: string) => controller.handle({ type: 'save_selection', text });
  return { messages, save };
}

describe('save_selection message', () => {
  it('needs text with content and of a limited length', () => {
    const parse = (text: unknown) => parseWebviewMessage({ type: 'save_selection', text });
    assert.deepEqual(parse(' a\n'), { type: 'save_selection', text: ' a\n' });
    assert.ok(parse('x'.repeat(2_000_000)));
    for (const text of [undefined, 1, '', ' \n\t', 'x'.repeat(2_000_001)]) assert.equal(parse(text), undefined);
  });
});

describe('saving a selection', () => {
  it('passes the text on and ignores a second one while the dialog is open', async () => {
    const saved: string[] = [];
    let close = () => {};
    const t = setup((text) => {
      saved.push(text);
      return new Promise<void>((resolve) => (close = resolve));
    });
    const first = t.save('jeden');
    await t.save('dwa');
    close();
    await first;
    const third = t.save('trzy');
    close();
    await third;
    assert.deepEqual(saved, ['jeden', 'trzy']);
    assert.deepEqual(t.messages, []);
  });

  it('adds nothing to the log on a failure and accepts the next one', async () => {
    let calls = 0;
    const t = setup(async () => {
      calls++;
      throw new Error('EACCES');
    });
    await t.save('a');
    await t.save('b');
    await tick();
    assert.equal(calls, 2);
    assert.deepEqual(t.messages, []);
  });

  it('does nothing without the dependency', async () => {
    const t = setup();
    await t.save('a');
    assert.deepEqual(t.messages, []);
  });
});
