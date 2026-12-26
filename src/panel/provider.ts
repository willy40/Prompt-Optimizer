import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { WINDOW_VIEW_TYPE, type ChatHost, type ChatHostDeps, type HostView, type WindowView } from './chatHost';
import { renderHtml, renderPlaceholder } from './html';

/** How long the new panel may take to become the active editor. */
const ACTIVATION_TIMEOUT_MS = 3000;

function webviewOptions(extensionUri: vscode.Uri): vscode.WebviewOptions {
  return {
    enableScripts: true,
    localResourceRoots: [
      vscode.Uri.joinPath(extensionUri, 'dist', 'webview'),
      vscode.Uri.joinPath(extensionUri, 'media'),
    ],
  };
}

/** `source` is the view or panel that owns the webview. */
function hostView(
  extensionUri: vscode.Uri,
  webview: vscode.Webview,
  source: { onDidDispose: vscode.Event<void> },
): HostView {
  let disposed = false;
  source.onDidDispose(() => (disposed = true));
  return {
    render(page) {
      if (disposed) return;
      const asUri = (...path: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, ...path)).toString();
      const params = {
        styleUri: asUri('media', 'main.css'),
        cspSource: webview.cspSource,
        nonce: randomBytes(16).toString('hex'),
      };
      webview.html =
        page === 'placeholder'
          ? renderPlaceholder(params)
          : renderHtml({ ...params, scriptUri: asUri('dist', 'webview', 'main.js'), detached: page === 'window' });
    },
    post(message) {
      // Posting to a disposed webview throws.
      if (!disposed) void webview.postMessage(message);
    },
    onMessage(listener) {
      webview.onDidReceiveMessage(listener);
    },
    onDispose(listener) {
      source.onDidDispose(listener);
    },
  };
}

export class ChatViewProvider implements vscode.WebviewViewProvider {
  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly host: ChatHost,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    view.webview.options = webviewOptions(this.extensionUri);
    this.host.setSidebar(hostView(this.extensionUri, view.webview, view));
  }
}

function createWindow(extensionUri: vscode.Uri): WindowView {
  const panel = vscode.window.createWebviewPanel(WINDOW_VIEW_TYPE, 'Claude Optimizer', vscode.ViewColumn.Active, {
    ...webviewOptions(extensionUri),
    retainContextWhenHidden: true,
  });
  return {
    ...hostView(extensionUri, panel.webview, panel),
    reveal: () => panel.reveal(),
    close: () => panel.dispose(),
  };
}

function isChatTabActive(): boolean {
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  return input instanceof vscode.TabInputWebview && input.viewType.endsWith(WINDOW_VIEW_TYPE);
}

/** The panel opens asynchronously, and the move command takes whatever editor is active. */
function chatTabActivated(): Promise<void> {
  if (isChatTabActive()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const check = () => {
      if (!isChatTabActive()) return;
      stop();
      resolve();
    };
    const listeners = [
      vscode.window.tabGroups.onDidChangeTabs(check),
      vscode.window.tabGroups.onDidChangeTabGroups(check),
    ];
    const timer = setTimeout(() => {
      stop();
      reject(new Error('The chat panel did not become active.'));
    }, ACTIVATION_TIMEOUT_MS);
    const stop = () => {
      clearTimeout(timer);
      for (const listener of listeners) listener.dispose();
    };
  });
}

async function moveToWindow(): Promise<void> {
  await chatTabActivated();
  await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow');
  // Otherwise files opened from the Explorer land in the chat window. The command locks the active
  // group, so only when that group holds the chat and nothing else.
  if (isChatTabActive() && vscode.window.tabGroups.activeTabGroup.tabs.length === 1) {
    await vscode.commands.executeCommand('workbench.action.lockEditorGroup');
  }
}

/**
 * A window reload drops the conversation, so a restored chat panel is closed at once, and its window
 * with it. Without a serializer VS Code restores the floating window empty.
 */
export function discardRestoredWindows(): vscode.Disposable {
  return vscode.window.registerWebviewPanelSerializer(WINDOW_VIEW_TYPE, {
    deserializeWebviewPanel: async (panel) => panel.dispose(),
  });
}

export function windowDeps(
  extensionUri: vscode.Uri,
  sidebarViewId: string,
): Pick<ChatHostDeps, 'createWindow' | 'moveToWindow' | 'focusSidebar'> {
  return {
    createWindow: () => createWindow(extensionUri),
    moveToWindow,
    focusSidebar: () => vscode.commands.executeCommand(`${sidebarViewId}.focus`),
  };
}
