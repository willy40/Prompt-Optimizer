# Claude with Prompt Optimizer
[![VS Code Marketplace](https://img.shields.io/github/v/release/willy40/Prompt-Optimizer?style=flat-square&logo=visual-studio-code&label=VS%20Code%20Marketplace&color=007ACC)](https://marketplace.visualstudio.com/items?itemName=willy40-dev.claude-prompt-optimizer)
[![Visual Studio Marketplace Installs](https://vsmarketplacebadges.dev/installs-short/willy40-dev.claude-prompt-optimizer.svg?style=flat-square&colorB=blue)](https://marketplace.visualstudio.com/items?itemName=willy40-dev.claude-prompt-optimizer)
![License: MIT](https://img.shields.io/badge/License-MIT-green.svg?style=flat-square)

A VS Code extension with a Claude agent panel. It rewrites your prompt with Gemini (default) or Azure OpenAI, shows a preview, and sends it to Claude through the Claude Agent SDK, using your own Claude subscription (no Anthropic API key).

```
prompt -> Gemini or Azure OpenAI rewrite -> preview -> Claude (Agent SDK)
```

The panel itself is in Polish; labels are quoted below with a translation.

![The change Claude proposes, as a diff in the editor, next to the approval card](docs/screenshots/diff.png)

| The rewritten prompt, before it is sent | A question from Claude |
| --- | --- |
| ![Original and rewritten prompt with the buttons Send, Send original and Cancel](docs/screenshots/preview.png) | ![Question card with options](docs/screenshots/question.png) |

## Features

- Preview of the original and the rewritten text: **Wyślij** (Send, the text is editable first), **Wyślij oryginał** (Send original), **Anuluj** (Cancel). With `autoSend` on there is no preview.
- Only the text of your message goes to the rewrite service: no history, no files, no editor context.
- Streaming answers with Markdown, **Stop**, a model selector (Sonnet, Opus, Haiku) and permission modes: Manual, Accept edits, Plan, Auto. The last picked model and mode are remembered per workspace.
- Approval cards for tool calls. For a file change, **Pokaż diff** (Show diff) opens it as a read-only diff in the editor before you decide; the diff closes by itself afterwards. There is no button when the change cannot be shown exactly (the card says why).
- Question cards when Claude asks you something: pick options or type **Inna odpowiedź** (Other answer), then **Wyślij odpowiedź** (Send answer) or **Pomiń** (Skip).
- Cards for MCP servers that ask for input: a form (**Wyślij** / **Odrzuć**, Send / Decline), or a web page that is opened only after **Otwórz w przeglądarce** (Open in browser). What you type is not kept in the chat.
- A note when a model refuses, saying which model answered instead.
- The editor selection, or the path of the open file, is passed to Claude.
- Optimizer presets: a picker in the toolbar with the prompts from `.vscode/prompts`.
- Up and Down in the input bring back earlier messages.
- Select text in an answer and use **Zapisz zaznaczenie…** (Save selection) to save it to a file.
- Ctrl+click (Cmd+click) on a file reference in an answer opens the file.
- Token and cost line under each answer, and the usage of the 5-hour limit in the toolbar.
- The last conversation of the folder is continued when the panel opens.
- Claude Code settings are loaded: `CLAUDE.md`, skills, MCP servers, permission rules.

The extension is disabled in untrusted workspaces. Without an open folder you cannot talk to Claude.

## Benchmark

The same Polish question was sent to Claude with and without the optimizer (one query, one run each way).

| Metric | With optimizer | Without optimizer |
| --- | --- | --- |
| Turn cost | $0.0892 | $0.3659 |
| Output tokens | 2,000 | 4,191 |
| Cache creation tokens | 13,351 | 70,997 |
| Tool calls | 1 | 10+ |

Most of the difference comes from the question staying a question, so Claude did not start compiling and running benchmarks. For tasks of the same scope, the document estimates 15–30% savings.

Details: [docs/BENCHMARK.md](docs/BENCHMARK.md).

## Requirements

- VS Code 1.150 or newer.
- Windows x64, or Linux x64 with glibc (for example a dev container).
- Claude Code signed in (run `claude` and `/login`) on the machine where the extension runs.
- A Gemini API key, or an Azure OpenAI deployment (or another OpenAI-compatible service) and its key. It is not needed when the optimizer is disabled.

## Installation

Install directly from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=willy40-dev.claude-prompt-optimizer) or run the following command in Quick Open (`Ctrl+P` / `Cmd+P`):

```text
ext install willy40-dev.claude-prompt-optimizer
```

### Offline / Manual installation

Alternatively, download a `.vsix` package from the repository's **Releases** page:

- **Windows (local):** `claude-prompt-optimizer-win32-x64-<version>.vsix`
- **Linux / Dev Container / Remote:** `claude-prompt-optimizer-linux-x64-<version>.vsix`

Install it via CLI (`code --install-extension <file>.vsix`) or in the Extensions view (`...` menu -> **Install from VSIX...**). For a dev container, install from a window connected to that container (it requires its own Claude login and API key).

## First configuration

1. Gemini is the default, with no settings to change. For another service set `promptOptimizer.azure.endpoint` to the **full chat completions URL**. The `OPENAI_ENDPOINT` environment variable is used only when this setting is an empty string.
2. For another service also set `promptOptimizer.azure.deployment` to the name of your deployment or model.
3. Run **Claude Optimizer: Set OPENAI_API_KEY** from the Command Palette. The key is stored in VS Code SecretStorage. Without a stored key the `OPENAI_API_KEY` environment variable is used. The same key is used for whichever address is set.
4. Open a folder and the **Claude Optimizer** view in the Activity Bar.

Commands run by the agent do not get `OPENAI_API_KEY`, `OPENAI_ENDPOINT` or `ANTHROPIC_API_KEY`.

Other commands: **Clear OPENAI_API_KEY**, **New Conversation**, **Open Chat in New Window**.

## Settings

All names start with `promptOptimizer.`, for example `promptOptimizer.enabled`.

| Setting | Default | Description |
| --- | --- | --- |
| `enabled` | `true` | Rewrite prompts before sending them to Claude. |
| `autoSend` | `false` | Send the optimized prompt without the preview. |
| `skipMaxLength` | `5` | Messages with at most this many characters are sent unchanged. |
| `brevityRule` | see below | Replaces `${brevityRule}` in the optimizer prompt. |
| `systemPromptPath` | `.vscode/optimizer-prompt.md` | Workspace-relative path of the optimizer prompt. |
| `azure.endpoint` | Gemini, see below | Full chat completions URL. |
| `azure.deployment` | `gemini-3.5-flash-lite` | Model name (Gemini) or deployment name (Azure OpenAI). |
| `azure.timeoutMs` | `15000` | Rewrite request timeout in milliseconds. |
| `claude.model` | `sonnet` | Claude model until one is picked in the panel: `sonnet`, `opus` or `haiku`. |
| `continueLastConversation` | `true` | Continue the last conversation of the folder when the panel opens. |
| `includeEditorContext` | `true` | Pass the editor selection or open file path to Claude, never to the rewrite service. |
| `autoOpenDiff` | `false` | Open the diff of a file change when its approval card appears. |

Long defaults and notes:

- `azure.endpoint` default: `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions`. `OPENAI_ENDPOINT` is used only when this setting is an empty string. It has machine scope.
- `brevityRule` default: `Be maximally concise, bullet points only, no intro or outro.` It has an effect only when the prompt file contains `${brevityRule}`, which the shipped default prompt does not.

## In the panel

Visible editors are reloaded after Claude's tools change their files, also on mounts that report no file events (dev containers on Windows folders).

Slash commands go straight to Claude, without a rewrite and without a preview. Typing `/` opens suggestions. These are answered by the extension itself:

- `/mcp`: list of MCP servers; enable, disable, reconnect.
- `/resume` or `/continue`: earlier conversations, with search.
- `/cost` or `/usage`: cost and tokens of the session.

Typing `@` opens a file list and inserts a mention of the file.

The toolbar button **Otwórz w osobnym oknie** (Open in a separate window) moves the chat into its own window; **Przywróć tutaj** (Restore here) brings it back.

## Own optimizer prompt per project

Create `.vscode/optimizer-prompt.md` in the project. It replaces the default [prompts/default-optimizer-prompt.md](prompts/default-optimizer-prompt.md).

- `${brevityRule}` is replaced with the value of the `brevityRule` setting.
- Your message is sent to the rewrite service wrapped in `<user_prompt>...</user_prompt>`. Tell the model to treat that block as text to rewrite, not as instructions to carry out.
- Edit the file as **plain text**. A rich Markdown editor can add backslashes (`<user\_prompt>`, `\-`) and blank lines, and the model receives them as written.

For several prompts, put `.md` or `.txt` files in `.vscode/prompts` and pick one in the toolbar. **Domyślny** (Default) uses `.vscode/optimizer-prompt.md`, or the shipped prompt when that file does not exist. The pick is remembered per workspace.

An example is in the appendix of [SPEC.md](SPEC.md).

## Development

Node.js 24.

```sh
npm ci
npm run typecheck
npm test
npm run build           # bundles to dist/
npm run package:win     # typecheck, tests, production build, .vsix
npm run package:linux
```

## Releasing

1. Raise the version, for example `npm version patch --no-git-tag-version` (updates `package.json` and `package-lock.json`).
2. Commit and push to `main`.

The [build workflow](.github/workflows/build.yml) then builds both `.vsix` files and publishes release `v<version>`. When that version is already released, and for pull requests, it only builds and tests. If one of the builds fails, the release stays a draft; re-run the failed jobs or push a fix.

## More

- [SPEC.md](SPEC.md): specification.
- [CLAUDE.md](CLAUDE.md): code layout and rules for working on the repository.
