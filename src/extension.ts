import { accessSync, chmodSync, constants } from 'node:fs';
import * as vscode from 'vscode';
import { createAgentSession } from './agent';
import { createAzureKeyStore, createPromptOptimizer, createPromptPresets } from './optimizer';
import type { OptimizerConfig } from './optimizer';
import {
  ChatController,
  ChatHost,
  ChatViewProvider,
  discardRestoredWindows,
  editorDiffs,
  editorFiles,
  editorRefresh,
  isClaudeModel,
  isFile,
  isProposalTab,
  pickEditorContext,
  saveTextAs,
  windowDeps,
} from './panel';
import { isPermissionMode } from './shared/permissionModes';
import type { AzureKeyStore, ClaudeModel } from './types';

const SECTION = 'promptOptimizer';
const VIEW_ID = 'promptOptimizer.chat';
/** Keys in `workspaceState`. */
const LAST_CONVERSATION = 'lastConversation';
const LAST_MODEL = 'lastModel';
const LAST_PERMISSION_MODE = 'lastPermissionMode';
const LAST_PRESET = 'lastPreset';

export function activate(context: vscode.ExtensionContext): void {
  const keyStore = createAzureKeyStore(context.secrets);
  const selectedPreset = () => context.workspaceState.get<string>(LAST_PRESET);
  const promptPresets = createPromptPresets({ getWorkspaceRoot: workspaceRoot });
  const optimizer = createPromptOptimizer({
    getConfig: () => ({ ...readOptimizerConfig(), preset: selectedPreset() }),
    keyStore,
    getWorkspaceRoot: workspaceRoot,
    defaultPromptPath: context.asAbsolutePath('prompts/default-optimizer-prompt.md'),
  });

  const diffs = editorDiffs(() => config().get('autoOpenDiff', false));

  const refreshEditors = editorRefresh();

  const lastModel = context.workspaceState.get(LAST_MODEL);
  const lastMode = context.workspaceState.get(LAST_PERMISSION_MODE);

  const controller = new ChatController({
    optimizer,
    createSession(broker, model, permissionMode, onSessionId) {
      const cwd = workspaceRoot();
      if (!cwd) throw new Error('Otwórz folder, aby rozmawiać z Claude.');
      makeBinaryExecutable(context);
      return createAgentSession({ cwd, model, permissionMode, broker, onSessionId });
    },
    lastConversation: {
      enabled: () => config().get('continueLastConversation', true),
      get: () => context.workspaceState.get<string>(LAST_CONVERSATION),
      set: (id) => void context.workspaceState.update(LAST_CONVERSATION, id),
    },
    initialModel: isClaudeModel(lastModel) ? lastModel : config().get<ClaudeModel>('claude.model', 'sonnet'),
    initialMode: isPermissionMode(lastMode) ? lastMode : 'default',
    rememberModel: (model) => void context.workspaceState.update(LAST_MODEL, model),
    rememberMode: (mode) => void context.workspaceState.update(LAST_PERMISSION_MODE, mode),
    getAutoSend: () => config().get('autoSend', false),
    getOptimizerEnabled: () => config().get('enabled', true),
    setOptimizerEnabled: (enabled) => updateSetting('enabled', enabled),
    getEditorContext: currentEditorContext,
    getContextEnabled: () => config().get('includeEditorContext', true),
    setContextEnabled: (enabled) => updateSetting('includeEditorContext', enabled),
    files: editorFiles(),
    saveText: saveTextAs,
    presets: {
      list: () => promptPresets.list(),
      selected: selectedPreset,
      select: (name) => void context.workspaceState.update(LAST_PRESET, name),
    },
    diff: diffs.deps,
    filesChanged: () => void refreshEditors(),
    // `openExternal` also takes a string and then opens it as written; a `Uri` would re-encode the query.
    openExternal: (url) => vscode.env.openExternal(url as unknown as vscode.Uri),
  });

  const host = new ChatHost({ controller, ...windowDeps(context.extensionUri, VIEW_ID) });

  context.subscriptions.push(
    host,
    controller,
    // After the controller, which closes the open diffs.
    diffs.disposable,
    discardRestoredWindows(),
    vscode.window.registerWebviewViewProvider(VIEW_ID, new ChatViewProvider(context.extensionUri, host), {
      // Without this, switching to another sidebar view would close the panel,
      // deny pending approval cards and lose the draft.
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('promptOptimizer.setAzureApiKey', () => setAzureApiKey(keyStore)),
    vscode.commands.registerCommand('promptOptimizer.clearAzureApiKey', () => clearAzureApiKey(keyStore)),
    vscode.commands.registerCommand('promptOptimizer.newConversation', () => controller.newConversation()),
    vscode.commands.registerCommand('promptOptimizer.openInWindow', () => host.openWindow()),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      rememberFile(editor);
      controller.editorChanged();
    }),
    vscode.window.onDidChangeTextEditorSelection(() => controller.editorChanged()),
    vscode.window.onDidChangeVisibleTextEditors(() => controller.editorChanged()),
    vscode.window.tabGroups.onDidChangeTabs(() => controller.editorChanged()),
    vscode.window.tabGroups.onDidChangeTabGroups(() => controller.editorChanged()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(SECTION)) controller.refreshState();
    }),
  );
}

/** The file the user was last in; a webview taking the focus leaves no active editor. */
let lastFileUri: vscode.Uri | undefined;

function rememberFile(editor: vscode.TextEditor | undefined): void {
  if (editor && isFile(editor.document.uri)) lastFileUri = editor.document.uri;
}

const textTabUri = (tab: vscode.Tab | undefined) =>
  tab?.input instanceof vscode.TabInputText ? tab.input.uri : undefined;

/** A proposed diff in front does not replace the user's file, as long as that one is open. */
function frontFile(tab: vscode.Tab | undefined): vscode.Uri | undefined {
  if (!isProposalTab(tab)) return textTabUri(tab);
  const last = lastFileUri?.toString();
  const tabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs);
  return tabs.some((other) => textTabUri(other)?.toString() === last) ? lastFileUri : undefined;
}

function currentEditorContext() {
  const { activeTabGroup, all } = vscode.window.tabGroups;
  const active = activeTabGroup.activeTab;
  const others = active?.input instanceof vscode.TabInputWebview ? all.filter((group) => !group.isActive) : [];
  rememberFile(vscode.window.activeTextEditor);
  return pickEditorContext({
    activeEditor: vscode.window.activeTextEditor,
    visibleEditors: vscode.window.visibleTextEditors,
    activeTabUri: frontFile(active),
    besideUris: others.flatMap((group) => frontFile(group.activeTab) ?? []),
    lastFileUri,
  });
}

/** A .vsix built on Windows loses the executable bit of the Linux binary. */
function makeBinaryExecutable(context: vscode.ExtensionContext): void {
  if (process.platform === 'win32') return;
  const file = context.asAbsolutePath(
    `node_modules/@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/claude`,
  );
  try {
    accessSync(file, constants.X_OK);
  } catch {
    try {
      chmodSync(file, 0o755);
    } catch {
      // Missing or read-only: starting the SDK reports the actual problem.
    }
  }
}

function config(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration(SECTION);
}

function workspaceRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

function readOptimizerConfig(): OptimizerConfig {
  const c = config();
  return {
    enabled: c.get('enabled', true),
    skipMaxLength: c.get('skipMaxLength', 5),
    brevityRule: c.get('brevityRule', ''),
    systemPromptPath: c.get('systemPromptPath', ''),
    endpoint: c.get(
      'azure.endpoint',
      'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    ),
    deployment: c.get('azure.deployment', 'gemini-3.5-flash-lite'),
    timeoutMs: c.get('azure.timeoutMs', 15000),
  };
}

function updateSetting(name: string, value: boolean): Thenable<void> {
  // A workspace value wins over the user value, so update the one in effect.
  const inWorkspace = config().inspect(name)?.workspaceValue !== undefined;
  return config().update(
    name,
    value,
    inWorkspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global,
  );
}

async function setAzureApiKey(keyStore: AzureKeyStore): Promise<void> {
  const key = await vscode.window.showInputBox({
    title: 'Klucz API (Gemini lub Azure OpenAI)',
    prompt: 'Klucz zostanie zapisany w SecretStorage.',
    password: true,
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim() ? undefined : 'Klucz nie może być pusty.'),
  });
  if (key === undefined) return;
  await keyStore.set(key);
  void vscode.window.showInformationMessage('Zapisano klucz API.');
}

async function clearAzureApiKey(keyStore: AzureKeyStore): Promise<void> {
  await keyStore.clear();
  const message = (await keyStore.get())
    ? 'Usunięto zapisany klucz. Nadal używana jest zmienna OPENAI_API_KEY.'
    : 'Usunięto klucz API.';
  void vscode.window.showInformationMessage(message);
}
