import { PERMISSION_MODES } from '../shared/permissionModes';

export interface PageParams {
  styleUri: string;
  cspSource: string;
  nonce: string;
}

export interface HtmlParams extends PageParams {
  scriptUri: string;
  /** The page of the detached window: its button returns the chat to the sidebar. */
  detached?: boolean;
}

function icon(path: string): string {
  return `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3"><path d="${path}"/></svg>`;
}

/** An arrow leaving a frame, and one entering it. */
const DETACH_ICON = icon('M6.5 3.5h-4v10h10v-4M9 2.5h4.5V7M13.5 2.5 7.5 8.5');
const ATTACH_ICON = icon('M6.5 3.5h-4v10h10v-4M12 8.5H7.5V4M7.5 8.5l6-6');

function page({ styleUri, cspSource, nonce }: PageParams, body: string): string {
  const csp = `default-src 'none'; style-src ${cspSource}; script-src 'nonce-${nonce}';`;
  return `<!DOCTYPE html>
<html lang="pl">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${styleUri}">
<title>Claude Optimizer</title>
</head>
<body>
${body}
</body>
</html>`;
}

/** Shown in the sidebar while the chat is in its own window. */
export function renderPlaceholder(params: PageParams): string {
  return page(
    params,
    `<div class="placeholder">
  <p>Czat jest w osobnym oknie</p>
  <button type="button" data-message="show_window">Pokaż okno</button>
  <button type="button" class="secondary" data-message="attach_back">Przywróć tutaj</button>
</div>
<script nonce="${params.nonce}">
const vscode = acquireVsCodeApi();
for (const node of document.querySelectorAll('button')) {
  node.addEventListener('click', () => vscode.postMessage({ type: node.dataset.message }));
}
</script>`,
  );
}

export function renderHtml(params: HtmlParams): string {
  const { scriptUri, nonce, detached } = params;
  const move = detached
    ? { id: 'attach-back', label: 'Przywróć do panelu bocznego', icon: ATTACH_ICON }
    : { id: 'open-window', label: 'Otwórz w osobnym oknie', icon: DETACH_ICON };
  const modes = Object.entries(PERMISSION_MODES)
    .map(
      ([value, { label, title }]) =>
        `<option value="${value}"><span><span>${label}</span><span class="description">${title}</span></span></option>`,
    )
    .join('\n        ');
  return page(
    params,
    `<header class="toolbar">
  <select id="model" class="pill" aria-label="Model Claude">
    <option value="sonnet">Sonnet</option>
    <option value="opus">Opus</option>
    <option value="haiku">Haiku</option>
  </select>
  <label class="toggle"><input type="checkbox" id="optimizer"> Optymalizacja</label>
  <select id="preset" class="pill" aria-label="Preset optymalizacji" title="Prompt systemowy optymalizatora z .vscode/prompts">
    <button><selectedcontent></selectedcontent></button>
    <option value="">Domyślny</option>
  </select>
  <button type="button" id="usage" class="usage" hidden></button>
  <button type="button" id="new-conversation" class="secondary">Nowa rozmowa</button>
  <button type="button" id="${move.id}" class="icon" title="${move.label}" aria-label="${move.label}">${move.icon}</button>
</header>
<main id="log" role="log" aria-live="polite" aria-relevant="additions" aria-label="Rozmowa" tabindex="0"></main>
<section id="cards" aria-live="polite" aria-label="Wymagane decyzje"></section>
<div class="status-row">
  <div id="status" role="status"></div>
  <button type="button" id="save-selection" class="secondary" hidden>Zapisz zaznaczenie…</button>
</div>
<footer class="composer">
  <div id="mentions" class="mentions" hidden></div>
  <div class="composer-box">
    <textarea id="input" rows="3" aria-label="Wiadomość" placeholder="Napisz wiadomość (Enter wysyła, Shift+Enter nowa linia)"></textarea>
    <div class="composer-row">
      <select id="permission-mode" class="pill" aria-label="Tryb uprawnień">
        <button><selectedcontent></selectedcontent></button>
        ${modes}
      </select>
      <button type="button" id="context" class="context" hidden></button>
      <button type="button" id="submit">Wyślij</button>
    </div>
  </div>
</footer>
<script nonce="${nonce}" src="${scriptUri}"></script>`,
  );
}
