// The preset picker of the view. Free of `vscode`; src/extension.ts injects the folder and the memory.

import type { HostMessage } from '../types';

export interface PresetDeps {
  list(): PromiseLike<string[]>;
  selected(): string | undefined;
  select(name: string | undefined): void;
}

export class Presets {
  /** One after another, so that an older listing never lands after a newer pick. */
  private queue: Promise<void> = Promise.resolve();
  private latest = 0;

  constructor(
    private readonly deps: PresetDeps,
    private readonly post: (message: HostMessage) => void,
  ) {}

  refresh(): Promise<void> {
    return this.sync();
  }

  /** No name is the default preset. An unknown one is refused and the view's select goes back. */
  pick(name: string | undefined): Promise<void> {
    return this.sync({ name });
  }

  private sync(wanted?: { name: string | undefined }): Promise<void> {
    const request = ++this.latest;
    const run = async () => {
      let names: string[] = [];
      try {
        names = await this.deps.list();
      } catch {
        // Same as an empty folder.
      }
      const known = (name: string | undefined) => name === undefined || names.includes(name);
      if (wanted && known(wanted.name)) this.deps.select(wanted.name);
      let selected = this.deps.selected();
      if (!known(selected)) this.deps.select((selected = undefined));
      // A waiting request sends its own state; this one would flash the old pick.
      if (request !== this.latest) return;
      this.post({ type: 'presets', names, ...(selected === undefined ? {} : { selected }) });
    };
    // A failing memory must not stop later requests.
    this.queue = this.queue.then(run).catch(() => {});
    return this.queue;
  }
}
