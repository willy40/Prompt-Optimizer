import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ChatController } from '../../src/panel/controller';
import type { FileState } from '../../src/panel/proposal';
import { refresher, type ShownFile } from '../../src/panel/refresh';
import type { AgentEvent, AgentSession } from '../../src/types';
import { noFiles } from './noFiles';

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const file = (text: string): FileState => ({ kind: 'file', bytes: Buffer.from(text) });

/** Editors with their disk files; `reload` takes the disk text over, as VS Code does. */
function setup() {
  const disk = new Map<string, FileState>();
  const editors = new Map<string, { text: string; dirty: boolean; encoding: string }>();
  const reloads: string[] = [];
  const reads: string[] = [];
  const control = { onRead: async (_path: string) => {}, failReload: false };
  const shown = (): ShownFile[] =>
    [...editors].map(([fsPath, editor]) => ({
      fsPath,
      encoding: editor.encoding,
      text: () => editor.text,
      isDirty: () => editor.dirty,
      reload: async () => {
        reloads.push(fsPath);
        if (control.failReload) throw new Error('no such command');
        const state = disk.get(fsPath);
        if (state?.kind === 'file') editor.text = Buffer.from(state.bytes).toString();
      },
    }));
  const encodings: string[] = [];
  const check = refresher({
    shown,
    async read(fsPath) {
      reads.push(fsPath);
      const state = disk.get(fsPath) ?? { kind: 'missing' };
      await control.onRead(fsPath);
      return state;
    },
    async decode(bytes, encoding) {
      encodings.push(encoding);
      return Buffer.from(bytes).toString(encoding === 'utf16le' ? 'utf16le' : 'utf8');
    },
  });
  const open = (name: string, text: string, onDisk: FileState | undefined, dirty = false, encoding = 'utf8') => {
    editors.set(name, { text, dirty, encoding });
    if (onDisk) disk.set(name, onDisk);
  };
  return { check, open, disk, editors, reloads, reads, encodings, control };
}

describe('reload of stale editors', () => {
  it('reloads only the files whose text differs', async () => {
    const t = setup();
    t.open('a', 'old\n', file('new\n'));
    t.open('b', 'same\n', file('same\n'));
    await t.check();
    assert.deepEqual(t.reloads, ['a']);
  });

  it('ignores a BOM and line ends', async () => {
    const t = setup();
    t.open('bom', 'x\ny\n', file('\uFEFFx\ny\n'));
    t.open('crlf', 'x\r\ny\r\n', file('x\ny\r\n'));
    t.open('cr', 'x\ny', file('x\ry'));
    await t.check();
    assert.deepEqual(t.reloads, []);
  });

  it('decodes with the encoding of the document', async () => {
    const t = setup();
    t.open('wide', 'zażółć', { kind: 'file', bytes: Buffer.from('\uFEFFzażółć', 'utf16le') }, false, 'utf16le');
    await t.check();
    assert.deepEqual(t.encodings, ['utf16le']);
    assert.deepEqual(t.reloads, []);
  });

  it('leaves unsaved, deleted, unreadable and too large files', async () => {
    const t = setup();
    t.open('dirty', 'mine', file('other'), true);
    t.open('gone', 'x', undefined);
    t.open('large', 'x', { kind: 'refused', reason: 'too large' });
    await t.check();
    assert.deepEqual(t.reloads, []);
    assert.ok(!t.reads.includes('dirty'));
  });

  it('leaves a file that becomes unsaved while it is read', async () => {
    const t = setup();
    t.open('a', 'old', file('new'));
    t.control.onRead = async () => void (t.editors.get('a')!.dirty = true);
    await t.check();
    assert.deepEqual(t.reloads, []);
  });

  it('goes on after a failed read or reload', async () => {
    const t = setup();
    t.open('a', 'old', file('new'));
    t.open('b', 'old', file('new'));
    t.control.failReload = true;
    await t.check();
    assert.deepEqual(t.reloads, ['a', 'b']);
    t.control.onRead = async (name) => {
      if (name === 'a') throw new Error('EIO');
    };
    t.reloads.length = 0;
    await t.check();
    assert.deepEqual(t.reloads, ['b']);
  });

  it('never runs two checks at once, and checks once more for the calls made meanwhile', async () => {
    const t = setup();
    t.open('a', 'v1', file('v1'));
    let release!: () => void;
    t.control.onRead = () => new Promise<void>((resolve) => (release = resolve));
    const first = t.check();
    await tick();
    // Written after the file has been read.
    t.disk.set('a', file('v2'));
    const second = t.check();
    const third = t.check();
    await tick();
    assert.equal(t.reads.length, 1);
    release();
    await tick();
    assert.equal(t.reads.length, 2);
    release();
    await Promise.all([first, second, third]);
    assert.equal(t.reads.length, 2);
    assert.deepEqual(t.reloads, ['a']);
  });

  it('works again after a check, also when nothing is shown', async () => {
    const t = setup();
    await t.check();
    t.open('a', 'old', file('new'));
    await t.check();
    assert.deepEqual(t.reloads, ['a']);
  });
});

describe('when the editors are checked', () => {
  it('asks after each tool and at the end of a turn, also of a dropped conversation', async () => {
    let listener: (event: AgentEvent) => void = () => {};
    const session = {
      onEvent: (next: (event: AgentEvent) => void) => {
        listener = next;
        return () => {};
      },
      send: async () => {},
      interrupt: async () => {},
      reset: async () => {},
      listCommands: async () => [],
      getUsage: async () => undefined,
      dispose: () => {},
    } as unknown as AgentSession;
    let asked = 0;
    const controller = new ChatController({
      files: noFiles,
      filesChanged: () => asked++,
      optimizer: { optimize: async () => ({ kind: 'skipped', reason: 'short' }) },
      createSession: () => session,
      initialModel: 'sonnet',
      getAutoSend: () => false,
      getOptimizerEnabled: () => true,
      setOptimizerEnabled: async () => {},
      getEditorContext: () => undefined,
      getContextEnabled: () => true,
      setContextEnabled: async () => {},
    });
    controller.attach(() => {});
    void controller.handle({ type: 'submit', text: 'go' });
    await tick();
    listener({ type: 'tool_start', toolUseId: '1', toolName: 'Bash', input: {} });
    assert.equal(asked, 0);
    listener({ type: 'tool_end', toolUseId: '1', isError: false });
    listener({ type: 'turn_end', reason: 'completed' });
    listener({ type: 'error', message: 'x' });
    assert.equal(asked, 3);
    await controller.newConversation();
    listener({ type: 'tool_end', toolUseId: '2', isError: false });
    assert.equal(asked, 4);
    controller.dispose();
  });
});
