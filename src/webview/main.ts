import { isPermissionMode, PERMISSION_MODES } from '../shared/permissionModes';
import { isCostCommand, isMcpPanelCommand, resumeSearch } from '../shared/slash';
import type {
  AgentEvent,
  Elicitation,
  ElicitationDraft,
  HostMessage,
  PermissionDecision,
  PermissionMode,
  PermissionRequest,
  Phase,
  PreviewDecision,
  QuestionAnswer,
  SessionMetrics,
  TurnUsage,
  UsageInfo,
  WebviewMessage,
} from '../types';
import { elicitationCard } from './elicitation';
import { cardWording, networkHost, planText, toolSummary } from './format';
import { historyKey, InputHistory, type Direction } from './inputHistory';
import { createMcpView } from './mcp';
import { formatMetrics, formatTurnUsage, TURN_USAGE_TITLE } from './metrics';
import { createPicker } from './picker';
import { presetOptions } from './presetPicker';
import { questionCard, questionRecordNode } from './question';
import { button, el, renderMarkdown, renderSections } from './render';
import { answerSelection, clipboardKey } from './selection';
import { createSessionsView } from './sessions';
import { formatUsage } from './usage';

interface SavedState {
  draft?: string;
  previewId?: string;
  previewText?: string;
}

declare function acquireVsCodeApi(): {
  postMessage(message: WebviewMessage): void;
  getState(): SavedState | undefined;
  setState(state: SavedState): void;
};

const vscode = acquireVsCodeApi();

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

const log = byId('log');
const cards = byId('cards');
const status = byId('status');
const working = byId('working');
const input = byId<HTMLTextAreaElement>('input');
const submitButton = byId<HTMLButtonElement>('submit');
const modelSelect = byId<HTMLSelectElement>('model');
const modeSelect = byId<HTMLSelectElement>('permission-mode');
const optimizerToggle = byId<HTMLInputElement>('optimizer');
const usageButton = byId<HTMLButtonElement>('usage');
const contextButton = byId<HTMLButtonElement>('context');
const presetSelect = byId<HTMLSelectElement>('preset');
const saveSelectionButton = byId<HTMLButtonElement>('save-selection');
const inputHistory = new InputHistory();
const picker = createPicker(
  input,
  byId('mentions'),
  (message) => vscode.postMessage(message),
  () => save({ draft: input.value }),
);

let phase: Phase = 'idle';
let contextEnabled = true;
let editorContext: string | undefined;
let saved: SavedState = vscode.getState() ?? {};
let lastSubmitted = '';
let lastKeystroke = 0;
/** The names the preset picker was built from. */
let presets = '[]';
let answer: { node: HTMLElement; text: string; scheduled: boolean } | undefined;
/** A `/cost` card added below the running answer; the answer's usage line goes above it. */
let interjected: HTMLElement | undefined;
/** The answers in the log, so that replaced text can be taken back. */
let answers: NonNullable<typeof answer>[] = [];
const tools = new Map<string, HTMLElement>();
const permissionCards = new Map<string, HTMLElement>();
let previewCard: HTMLElement | undefined;

function save(patch: SavedState): void {
  saved = { ...saved, ...patch };
  vscode.setState(saved);
  const { draft = '', previewId: id, previewText: text } = saved;
  const preview = id !== undefined && text !== undefined ? { id, text } : undefined;
  vscode.postMessage({ type: 'draft', draft, ...(preview ? { preview } : {}) });
}

/** The host's copy wins: this view's saved state can be from before the chat moved. */
function takeDraft(draft: string, preview?: { id: string; text: string }): void {
  picker.close();
  inputHistory.reset();
  input.value = draft;
  saved = { draft, ...(preview ? { previewId: preview.id, previewText: preview.text } : {}) };
  vscode.setState(saved);
}

/** Keeps the log pinned to the bottom only if it already was there. */
function withScroll(change: () => void): void {
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 8;
  change();
  if (atBottom) log.scrollTop = log.scrollHeight;
  // Rebuilding an answer can drop the selection without an event.
  showSaveSelection();
}

function selectedAnswer(): string | undefined {
  const selection = document.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return undefined;
  const range = selection.getRangeAt(0);
  return answerSelection(
    { start: range.startContainer, end: range.endContainer, text: selection.toString() },
    (node: Node) => {
      const element = node instanceof Element ? node : node.parentElement;
      const found = element?.closest('.message.assistant');
      return found && log.contains(found) ? found : null;
    },
    (found) => {
      const rest = range.cloneRange();
      rest.setStartAfter(found);
      return !rest.toString().trim();
    },
  );
}

function showSaveSelection(): void {
  saveSelectionButton.hidden = selectedAnswer() === undefined;
}

function append(node: HTMLElement): void {
  withScroll(() => log.append(node));
}

function isTyping(): boolean {
  return document.activeElement === input && (input.value !== '' || Date.now() - lastKeystroke < 1500);
}

/** A new card must not pull focus away from text entry or from another card. */
function mayTakeFocus(): boolean {
  return !isTyping() && !cards.contains(document.activeElement);
}

function flushAnswer(): void {
  const current = answer;
  if (!current) return;
  current.scheduled = false;
  withScroll(() => renderMarkdown(current.node, current.text));
}

function endAnswer(): void {
  flushAnswer();
  answer = undefined;
}

function appendText(text: string): void {
  if (!answer) {
    interjected = undefined;
    answer = { node: el('div', 'message assistant'), text: '', scheduled: false };
    append(answer.node);
    answers.push(answer);
  }
  answer.text += text;
  if (!answer.scheduled) {
    answer.scheduled = true;
    requestAnimationFrame(flushAnswer);
  }
}

function endTools(label: string): void {
  for (const entry of tools.values()) setToolStatus(entry, label);
  tools.clear();
}

function setToolStatus(entry: HTMLElement, label: string): void {
  const node = entry.querySelector('.tool-status');
  if (node) node.textContent = label;
}

function addTurnUsage(usage: TurnUsage | undefined): void {
  if (usage) {
    const line = el('div', 'turn-usage', formatTurnUsage(usage));
    line.title = TURN_USAGE_TITLE;
    withScroll(() => log.insertBefore(line, interjected ?? null));
  }
  interjected = undefined;
}

/** Drops replaced tool rows, and the last occurrence of replaced answer text. */
function retract(text: string, toolUseIds: string[]): void {
  for (const id of toolUseIds) {
    log.querySelector(`[data-tool="${CSS.escape(id)}"]`)?.remove();
    tools.delete(id);
  }
  if (!text) return;
  for (let i = answers.length - 1; i >= 0; i--) {
    const entry = answers[i]!;
    const at = entry.text.lastIndexOf(text);
    if (at < 0) continue;
    entry.text = entry.text.slice(0, at) + entry.text.slice(at + text.length);
    if (entry.text) withScroll(() => renderMarkdown(entry.node, entry.text));
    else {
      entry.node.remove();
      answers.splice(i, 1);
      if (answer === entry) answer = undefined;
    }
    return;
  }
}

function onAgentEvent(event: AgentEvent): void {
  switch (event.type) {
    case 'text_delta':
      appendText(event.text);
      return;
    case 'tool_start': {
      endAnswer();
      interjected = undefined;
      const entry = el('details', 'tool');
      entry.dataset.tool = event.toolUseId;
      const summary = el('summary');
      summary.append(
        el('strong', undefined, event.toolName),
        el('span', 'tool-hint', toolSummary(event.input, event.toolName)),
        el('span', 'tool-status', 'w toku'),
      );
      entry.append(summary, ...renderSections(event.toolName, event.input));
      tools.set(event.toolUseId, entry);
      append(entry);
      return;
    }
    case 'note':
      endAnswer();
      append(el('div', 'note', event.text));
      return;
    case 'retract':
      retract(event.text, event.toolUseIds);
      return;
    case 'question': {
      endAnswer();
      interjected = undefined;
      const record = questionRecordNode(event.record);
      record.dataset.tool = event.toolUseId;
      append(record);
      return;
    }
    case 'tool_end': {
      const entry = tools.get(event.toolUseId);
      if (!entry) return;
      entry.classList.toggle('failed', event.isError);
      setToolStatus(entry, event.isError ? 'błąd' : 'gotowe');
      tools.delete(event.toolUseId);
      return;
    }
    case 'turn_end':
      endAnswer();
      endTools(event.reason === 'interrupted' ? 'przerwane' : 'zakończone');
      if (event.reason === 'interrupted') append(el('div', 'note', 'Przerwano.'));
      addTurnUsage(event.usage);
      return;
    case 'error':
      endAnswer();
      append(el('div', 'message error', `Błąd: ${event.message}`));
      addTurnUsage(event.usage);
      return;
  }
}

function addUserMessage(sent: string, original?: string, context?: string): void {
  endAnswer();
  interjected = undefined;
  append(userMessage(sent, original, context));
  log.scrollTop = log.scrollHeight;
}

function userMessage(sent: string, original?: string, context?: string): HTMLElement {
  const node = el('div', 'message user');
  node.append(el('div', 'label', original === undefined ? 'Ty' : 'Wysłano (po optymalizacji)'));
  node.append(el('div', 'text', sent));
  if (original !== undefined) {
    const details = el('details');
    details.append(el('summary', undefined, 'Oryginał'), el('div', 'text', original));
    node.append(details);
  }
  if (context !== undefined) node.append(el('div', 'note', `Kontekst: ${context}`));
  return node;
}

/** Goes below a streaming answer without ending it, so its Markdown is not split. */
function addMetrics(command: string, metrics: SessionMetrics): void {
  flushAnswer();
  const card = el('div', 'card');
  const list = el('dl', 'metrics');
  for (const [label, value] of formatMetrics(metrics)) list.append(el('dt', undefined, label), el('dd', undefined, value));
  card.append(el('div', 'title', 'Metryki sesji'), list);
  const asked = userMessage(command);
  interjected ??= asked;
  append(asked);
  append(card);
  log.scrollTop = log.scrollHeight;
}

function removePreview(): void {
  previewCard?.remove();
  previewCard = undefined;
}

function restoreInput(text: string): void {
  picker.close();
  inputHistory.reset();
  input.value = input.value ? `${text}\n${input.value}` : text;
  save({ draft: input.value });
  input.focus();
}

function decidePreview(card: HTMLElement, id: string, decision: PreviewDecision): void {
  // Disabled until the host changes the phase, so a double click does nothing.
  for (const node of card.querySelectorAll('button')) node.disabled = true;
  vscode.postMessage({ type: 'preview_decision', id, decision });
}

function cancelButton(card: HTMLElement, id: string, original: string): HTMLButtonElement {
  return button(
    'Anuluj',
    () => {
      decidePreview(card, id, { action: 'cancel' });
      restoreInput(original);
    },
    'secondary',
  );
}

function originalBlock(original: string): HTMLElement {
  const wrapper = el('div', 'section');
  const pre = el('pre', 'wrap', original);
  pre.tabIndex = 0;
  wrapper.append(el('div', 'label', 'Oryginał'), pre);
  return wrapper;
}

function showPreview(id: string, original: string, optimized: string): void {
  removePreview();
  const card = el('div', 'card');
  const editor = el('textarea');
  editor.rows = 6;
  editor.value = saved.previewId === id ? (saved.previewText ?? optimized) : optimized;
  const label = el('label', 'label', 'Po optymalizacji (można edytować)');
  editor.id = 'preview-text';
  label.htmlFor = editor.id;

  const send = button('Wyślij', () => decidePreview(card, id, { action: 'send', text: editor.value }));
  send.disabled = !editor.value.trim();
  editor.addEventListener('input', () => {
    send.disabled = !editor.value.trim();
    save({ previewId: id, previewText: editor.value });
  });

  const actions = el('div', 'actions');
  actions.append(
    send,
    button('Wyślij oryginał', () => decidePreview(card, id, { action: 'send_original' }), 'secondary'),
    cancelButton(card, id, original),
  );
  card.append(originalBlock(original), label, editor, actions);
  const focus = mayTakeFocus();
  previewCard = card;
  cards.append(card);
  if (focus) editor.focus();
}

function showFailure(id: string, original: string, error: string): void {
  removePreview();
  const card = el('div', 'card failed');
  const actions = el('div', 'actions');
  actions.append(
    button('Wyślij oryginał', () => decidePreview(card, id, { action: 'send_original' })),
    cancelButton(card, id, original),
  );
  card.append(
    el('div', 'title', 'Optymalizacja nie powiodła się'),
    el('div', 'text', error),
    originalBlock(original),
    actions,
  );
  previewCard = card;
  cards.append(card);
}

function closePermission(id: string): void {
  const card = permissionCards.get(id);
  if (!card) return;
  const hadFocus = card.contains(document.activeElement);
  card.remove();
  permissionCards.delete(id);
  if (hadFocus) input.focus();
}

function showPermission(request: PermissionRequest, draft?: QuestionAnswer[]): void {
  closePermission(request.id);
  if (request.questions) {
    const card = questionCard(request.id, request.questions, draft, (message) => vscode.postMessage(message));
    const focus = mayTakeFocus();
    permissionCards.set(request.id, card);
    cards.append(card);
    if (focus) card.querySelector('input')?.focus();
    return;
  }
  const card = el('div', 'card');
  card.setAttribute('role', 'group');
  const plan = planText(request.toolName, request.input);
  const { isPlan, heading, allow, deny: refuse, text, warning } = cardWording(request.toolName, request.input);
  card.setAttribute('aria-label', heading);
  card.append(el('div', 'title', heading));
  if (request.title) card.append(el('div', 'text', request.title));
  if (request.description) card.append(el('div', 'text muted', request.description));
  if (text) card.append(el('div', 'text', text));
  if (warning) card.append(el('div', 'text warning', warning));
  if (plan !== undefined) {
    const body = el('div', 'plan');
    body.tabIndex = 0;
    renderMarkdown(body, plan);
    card.append(body);
  } else if (isPlan) {
    card.append(el('div', 'text muted', 'Claude nie dołączył treści planu.'));
  } else if (!networkHost(request.toolName, request.input)) {
    card.append(...renderSections(request.toolName, request.input));
  }

  const decide = (decision: PermissionDecision) => {
    for (const node of card.querySelectorAll('button')) node.disabled = true;
    vscode.postMessage({ type: 'permission_decision', id: request.id, decision });
  };
  const deny = button(refuse, () => decide('deny'), 'secondary');
  const actions = el('div', 'actions');
  actions.append(button(allow, () => decide('allow')));
  if (request.canAlwaysAllow && !isPlan) {
    actions.append(button('Zawsze zezwalaj', () => decide('allow_always'), 'secondary'));
  }
  actions.append(deny);
  card.append(actions);

  const focus = request.defaultToNo && mayTakeFocus();
  permissionCards.set(request.id, card);
  cards.append(card);
  if (focus) deny.focus();
}

/** The button and the remark of a file change, which arrive after the card. */
function showDiff(id: string, available: boolean, note?: string): void {
  const card = permissionCards.get(id);
  const actions = card?.querySelector('.actions');
  if (!card || !actions) return;
  let show = actions.querySelector<HTMLButtonElement>('.show-diff');
  if (available && !show) {
    show = button('Pokaż diff', () => vscode.postMessage({ type: 'show_diff', id }), 'secondary show-diff');
    // At the end, so that no other button moves.
    actions.append(show);
  } else if (!available && show) {
    if (document.activeElement === show) actions.querySelector('button')?.focus();
    show.remove();
  }
  // Below the buttons, for the same reason.
  card.querySelector('.diff-note')?.remove();
  if (note) card.append(el('div', 'text muted diff-note', note));
}

function showElicitation(request: Elicitation, draft?: ElicitationDraft, error?: string): void {
  const previous = permissionCards.get(request.id);
  const hadFocus = previous?.contains(document.activeElement) ?? false;
  previous?.remove();
  const card = elicitationCard(request, draft, error, (message) => vscode.postMessage(message));
  const focus = hadFocus || (!previous && mayTakeFocus());
  permissionCards.set(request.id, card);
  cards.append(card);
  // No button takes the focus by itself, so that Enter never consents to anything.
  if (focus) card.querySelector<HTMLElement>('input, .link-url')?.focus();
}

const mcpView = createMcpView(cards, (message) => vscode.postMessage(message), () => input.focus());

const sessionsView = createSessionsView(cards, (message) => vscode.postMessage(message), () => input.focus());

function updateControls(): void {
  sessionsView.setLocked(phase !== 'idle');
  const busy = phase === 'optimizing' || phase === 'running';
  working.hidden = !busy;
  submitButton.textContent = busy ? 'Stop' : 'Wyślij';
  submitButton.disabled = phase === 'awaiting_preview';
  status.textContent =
    phase === 'optimizing' ? 'Optymalizuję…' : phase === 'running' ? 'Claude pracuje…' : '';
}

function showUsage(usage: UsageInfo): void {
  const { label, details, level } = formatUsage(usage);
  usageButton.textContent = label;
  usageButton.title = details;
  usageButton.setAttribute('aria-label', `${label}. ${details}`);
  usageButton.dataset.level = level;
  usageButton.hidden = false;
}

function showMode(mode: PermissionMode): void {
  modeSelect.value = mode;
  modeSelect.title = PERMISSION_MODES[mode].title;
}

function showContext(): void {
  contextButton.hidden = editorContext === undefined;
  if (editorContext === undefined) return;
  contextButton.textContent = contextEnabled ? `Kontekst: ${editorContext}` : `Bez kontekstu (${editorContext})`;
  contextButton.title = contextEnabled
    ? 'Claude dostanie zaznaczenie albo ścieżkę pliku. Kliknij, aby wyłączyć.'
    : 'Claude nie dostanie nic z edytora. Kliknij, aby włączyć.';
}

/** A step through the sent messages. False when the arrow keeps its usual effect. */
function browseHistory(direction: Direction): boolean {
  const step = inputHistory.move(direction, input.value, input.selectionStart, input.selectionEnd);
  if (!step) return false;
  if (step === 'stay') return true;
  // Setting the value fires no `input`, so the suggestions stay closed.
  picker.close();
  input.value = step.text;
  input.setSelectionRange(step.caret, step.caret);
  input.scrollTop = direction === 'up' ? 0 : input.scrollHeight;
  save({ draft: input.value });
  return true;
}

function showPresets(names: string[], selected = ''): void {
  const key = JSON.stringify(names);
  // In an open popup an option has the focus, which goes with it.
  const inPopup = document.activeElement instanceof HTMLOptionElement && presetSelect.contains(document.activeElement);
  // Left alone when unchanged, so that an open popup does not flicker.
  if (key !== presets) {
    presets = key;
    for (const node of presetSelect.querySelectorAll('option')) node.remove();
    for (const { value, label } of presetOptions(names)) {
      const node = el('option', undefined, label);
      node.value = value;
      presetSelect.append(node);
    }
  }
  const value = names.includes(selected) ? selected : '';
  if (presetSelect.value !== value || !presetSelect.selectedOptions.length) presetSelect.value = value;
  if (inPopup && !presetSelect.contains(document.activeElement)) presetSelect.selectedOptions[0]?.focus();
}

function lockPresets(): void {
  presetSelect.disabled = !optimizerToggle.checked;
}

function clearLog(): void {
  answer = undefined;
  answers = [];
  interjected = undefined;
  tools.clear();
  permissionCards.clear();
  previewCard = undefined;
  mcpView.show(undefined);
  sessionsView.show(undefined);
  log.replaceChildren();
  cards.replaceChildren();
  showSaveSelection();
}

function submit(): void {
  picker.close();
  const text = input.value;
  // Answered with a card in any phase, so the phase does not change.
  if (isMcpPanelCommand(text) || isCostCommand(text) || resumeSearch(text) !== undefined) {
    input.value = '';
    inputHistory.reset();
    save({ draft: '' });
    vscode.postMessage({ type: 'submit', text });
    return;
  }
  if (phase !== 'idle' || !text.trim()) return;
  // Set locally so a second Enter cannot submit before the host answers.
  phase = 'optimizing';
  lastSubmitted = text;
  input.value = '';
  inputHistory.reset();
  save({ draft: '' });
  updateControls();
  vscode.postMessage({ type: 'submit', text });
}

window.addEventListener('message', (event: MessageEvent<HostMessage>) => {
  const message = event.data;
  switch (message.type) {
    case 'state':
      phase = message.state.phase;
      modelSelect.value = message.state.model;
      showMode(message.state.permissionMode);
      optimizerToggle.checked = message.state.optimizerEnabled;
      lockPresets();
      contextEnabled = message.state.contextEnabled;
      showContext();
      if (phase !== 'awaiting_preview') removePreview();
      updateControls();
      return;
    case 'user_message':
      inputHistory.add(message.original ?? message.sent);
      addUserMessage(message.sent, message.original, message.context);
      return;
    case 'preview':
      showPreview(message.id, message.original, message.optimized);
      return;
    case 'optimize_failed':
      showFailure(message.id, message.original, message.error);
      return;
    case 'agent_event':
      onAgentEvent(message.event);
      return;
    case 'permission_request':
      showPermission(message.request, message.draft);
      return;
    case 'elicitation_request':
      showElicitation(message.request, message.draft, message.error);
      return;
    case 'permission_diff':
      showDiff(message.id, message.available, message.note);
      return;
    case 'permission_closed':
      closePermission(message.id);
      return;
    case 'editor_context':
      editorContext = message.label;
      showContext();
      return;
    case 'usage':
      showUsage(message.usage);
      return;
    case 'session_metrics':
      addMetrics(message.command, message.metrics);
      return;
    case 'mcp':
      mcpView.show(message.card);
      return;
    case 'sessions':
      sessionsView.show(message.card);
      return;
    case 'note':
      endAnswer();
      append(el('div', 'note', message.text));
      return;
    case 'conversation_reset':
      inputHistory.clear();
      clearLog();
      return;
    case 'presets':
      showPresets(message.names, message.selected);
      return;
    case 'file_results':
      picker.results(message.id, message.files);
      return;
    case 'commands':
      picker.commands(message.commands);
      return;
    case 'draft':
      takeDraft(message.draft, message.preview);
      if (message.submitted !== undefined) lastSubmitted = message.submitted;
      return;
  }
});

input.addEventListener('keydown', (event) => {
  lastKeystroke = Date.now();
  if (picker.keydown(event)) return;
  const direction = historyKey(event);
  if (direction) {
    if (browseHistory(direction)) event.preventDefault();
    return;
  }
  // keyCode 229 covers the Enter that ends IME composition.
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  submit();
});
input.addEventListener('input', () => {
  inputHistory.reset();
  save({ draft: input.value });
});

submitButton.addEventListener('click', () => {
  if (phase === 'idle') {
    submit();
    return;
  }
  if (phase === 'optimizing' && lastSubmitted) restoreInput(lastSubmitted);
  vscode.postMessage({ type: 'stop' });
});

modelSelect.addEventListener('change', () => {
  const model = modelSelect.value;
  if (model === 'sonnet' || model === 'opus' || model === 'haiku') {
    vscode.postMessage({ type: 'set_model', model });
  }
});
modeSelect.addEventListener('change', () => {
  const mode = modeSelect.value;
  if (isPermissionMode(mode)) vscode.postMessage({ type: 'set_permission_mode', mode });
});
optimizerToggle.addEventListener('change', () => {
  lockPresets();
  vscode.postMessage({ type: 'set_optimizer_enabled', enabled: optimizerToggle.checked });
});
presetSelect.addEventListener('change', () => {
  const name = presetSelect.value;
  vscode.postMessage({ type: 'set_preset', ...(name ? { name } : {}) });
});
// Read again just before the list can open, as files come and go.
for (const type of ['pointerenter', 'focus']) {
  presetSelect.addEventListener(type, () => vscode.postMessage({ type: 'presets_request' }));
}
document.addEventListener('selectionchange', showSaveSelection);
// Pressing the button must not clear the selection.
saveSelectionButton.addEventListener('mousedown', (event) => event.preventDefault());
saveSelectionButton.addEventListener('click', () => {
  // Read at the click, so that a selection that is gone is never sent.
  const text = selectedAnswer();
  if (text !== undefined) vscode.postMessage({ type: 'save_selection', text });
  showSaveSelection();
});
contextButton.addEventListener('click', () => {
  vscode.postMessage({ type: 'set_context_enabled', enabled: !contextEnabled });
});
usageButton.addEventListener('click', () => vscode.postMessage({ type: 'refresh_usage' }));
byId('new-conversation').addEventListener('click', () => {
  lastSubmitted = '';
  vscode.postMessage({ type: 'new_conversation' });
});

// The toolbar holds one of the two, depending on where the page is shown.
document.getElementById('open-window')?.addEventListener('click', () => vscode.postMessage({ type: 'open_in_window' }));
document.getElementById('attach-back')?.addEventListener('click', () => vscode.postMessage({ type: 'attach_back' }));

// File references of answers. Ctrl+click (Cmd on macOS) opens them; a plain click only selects text.
const isMac = navigator.userAgent.includes('Mac');
const modifier = (event: MouseEvent | KeyboardEvent) => (isMac ? event.metaKey : event.ctrlKey);

function fileRefOf(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>('.file-ref') : null;
}

function openRef(node: HTMLElement): void {
  const { path = '', line, endLine } = node.dataset;
  vscode.postMessage({
    type: 'open_file',
    path,
    ...(line ? { line: Number(line) } : {}),
    ...(endLine ? { endLine: Number(endLine) } : {}),
  });
}

// On press, because a streaming answer is rebuilt on every frame and a click would get lost.
document.addEventListener('mousedown', (event) => {
  const node = fileRefOf(event.target);
  if (!node || event.button !== 0 || !modifier(event)) return;
  event.preventDefault();
  openRef(node);
});
document.addEventListener('keydown', (event) => {
  const node = fileRefOf(event.target);
  if (node && event.key === 'Enter') {
    event.preventDefault();
    openRef(node);
  }
});
// VS Code's webview preload forwards every keydown that reaches `window` to the workbench, which cancels the
// browser's copy and can run select all and copy in the active editor. So these keys are handled here.
const TEXT_FIELDS =
  'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="url"], input[type="email"], input[type="number"]';
/** The texts that select all takes one at a time. */
const BLOCKS =
  '.text, .message.assistant, .message.error, .note, .plan, .tool, .section > pre, pre.wrap, pre.preview, .metrics, .link-url';

function blockOf(node: Node | null): Element | null {
  const element = node instanceof Element ? node : (node?.parentElement ?? null);
  // The summary of "Oryginał" stands for the text it opens.
  const original = element?.closest('.message.user details[open] > summary')?.parentElement?.querySelector('.text');
  return original ?? element?.closest(BLOCKS) ?? null;
}

/** The text last clicked. A click on selected text, or one that brings the focus back, can leave no caret there. */
let clickedBlock: Element | null = null;
document.addEventListener('mousedown', (event) => {
  clickedBlock = event.target instanceof Node ? blockOf(event.target) : null;
});

document.addEventListener('keydown', (event) => {
  const action = event.defaultPrevented ? undefined : clipboardKey(event, isMac);
  if (!action) return;
  event.stopPropagation();
  event.preventDefault();
  const target = event.target instanceof Element ? event.target : null;
  const field = target?.matches(TEXT_FIELDS) ? (target as HTMLInputElement | HTMLTextAreaElement) : undefined;
  const selection = document.getSelection();
  if (action === 'copy') {
    // With nothing selected the clipboard is left as it is.
    const inField = field !== undefined && field.selectionStart !== field.selectionEnd;
    if (inField || (selection && !selection.isCollapsed)) document.execCommand('copy');
    return;
  }
  if (field) {
    field.select();
    return;
  }
  const anchor = selection?.anchorNode ?? null;
  const inChat = log.contains(anchor) || cards.contains(anchor);
  const clicked = clickedBlock?.isConnected ? clickedBlock : null;
  selection?.selectAllChildren(blockOf(target) ?? clicked ?? (inChat ? blockOf(anchor) : null) ?? log);
});

/** While the modifier is held, the hovered reference looks like a link. */
const showModifier = (event: MouseEvent | KeyboardEvent) => document.body.classList.toggle('mod-down', modifier(event));
window.addEventListener('keydown', showModifier);
window.addEventListener('keyup', showModifier);
window.addEventListener('mousemove', showModifier);
window.addEventListener('blur', () => document.body.classList.remove('mod-down'));

input.value = saved.draft ?? '';
updateControls();
vscode.postMessage({ type: 'ready', ...(saved.draft ? { draft: saved.draft } : {}) });
