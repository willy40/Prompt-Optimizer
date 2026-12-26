import type { HostMessage } from '../types';
import type { ChatController } from './controller';
import { parseWebviewMessage } from './validate';

/** Also named in the `onWebviewPanel:` activation event of package.json. */
export const WINDOW_VIEW_TYPE = 'promptOptimizer.chatWindow';

export type Page = 'sidebar' | 'window' | 'placeholder';

/** A webview that can show the chat; the part of it that is needed here. */
export interface HostView {
  render(page: Page): void;
  post(message: HostMessage): void;
  onMessage(listener: (message: unknown) => void): void;
  onDispose(listener: () => void): void;
}

export interface WindowView extends HostView {
  reveal(): void;
  close(): void;
}

export interface ChatHostDeps {
  controller: Pick<ChatController, 'attach' | 'handle'>;
  createWindow(): WindowView;
  /** Moves the panel just created into its own window; on failure it stays a tab. */
  moveToWindow(): PromiseLike<void>;
  focusSidebar(): PromiseLike<unknown>;
  /** How long "Przywróć tutaj" waits for a sidebar view that did not exist yet. */
  sidebarTimeoutMs?: number;
}

/**
 * Owns which view hosts the chat: the sidebar, or the detached window while there is one.
 * The conversation stays in the one controller, so switching only changes where it posts.
 */
export class ChatHost {
  private sidebar: HostView | undefined;
  private window: WindowView | undefined;
  /** View the controller posts to, and the only one whose messages reach it. */
  private current: HostView | undefined;
  private detach: (() => void) | undefined;
  private sidebarWaiters: (() => void)[] = [];
  private disposed = false;

  constructor(private readonly deps: ChatHostDeps) {}

  setSidebar(view: HostView): void {
    this.sidebar = view;
    this.listen(view, () => {
      if (this.sidebar !== view) return;
      this.sidebar = undefined;
      if (this.current === view) this.drop();
    });
    if (this.window) view.render('placeholder');
    else this.show(view, 'sidebar');
    for (const resolve of this.sidebarWaiters.splice(0)) resolve();
  }

  async openWindow(): Promise<void> {
    if (this.disposed) return;
    if (this.window) return this.window.reveal();
    const view = this.deps.createWindow();
    this.window = view;
    this.listen(view, () => this.windowClosed(view));
    this.show(view, 'window');
    this.sidebar?.render('placeholder');
    try {
      await this.deps.moveToWindow();
    } catch {
      // The chat stays usable as an editor tab.
    }
  }

  /** "Przywróć tutaj": shows the sidebar, then closes the window. */
  async attachBack(): Promise<void> {
    const view = this.window;
    if (!view) return;
    try {
      await this.deps.focusSidebar();
      await this.sidebarReady();
    } catch {
      // Closed anyway; without a sidebar that denies pending approvals.
    }
    if (this.window === view) view.close();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.window?.close();
  }

  private listen(view: HostView, disposed: () => void): void {
    view.onMessage((message) => this.receive(view, message));
    view.onDispose(disposed);
  }

  /** Attaches before the previous view is dropped, so pending approvals are not denied. */
  private show(view: HostView, page: Page): void {
    const previous = this.detach;
    this.current = view;
    this.detach = this.deps.controller.attach((message) => view.post(message));
    previous?.();
    view.render(page);
  }

  private drop(): void {
    this.detach?.();
    this.detach = undefined;
    this.current = undefined;
  }

  private windowClosed(view: WindowView): void {
    if (this.window !== view) return;
    this.window = undefined;
    if (this.sidebar && !this.disposed) this.show(this.sidebar, 'sidebar');
    else this.drop();
  }

  private sidebarReady(): Promise<void> {
    if (this.sidebar) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, this.deps.sidebarTimeoutMs ?? 3000);
      this.sidebarWaiters.push(done);
    });
  }

  private receive(view: HostView, raw: unknown): void {
    const message = parseWebviewMessage(raw);
    if (!message) return;
    // The placeholder is never the current view, so its two buttons are checked first.
    if (message.type === 'show_window' || message.type === 'attach_back') {
      if (view !== this.sidebar && view !== this.window) return;
      if (message.type === 'show_window') this.window?.reveal();
      else void this.attachBack();
      return;
    }
    if (view !== this.current) return;
    if (message.type === 'open_in_window') void this.openWindow();
    else void this.deps.controller.handle(message);
  }
}
