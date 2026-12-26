# Claude with Prompt Optimizer

A VS Code extension with a Claude agent panel. It rewrites your prompt with Azure OpenAI, shows a preview, and sends it to Claude through the Claude Agent SDK, using your own Claude subscription (no Anthropic API key).

```
prompt -> Azure OpenAI rewrite -> preview -> Claude (Agent SDK)
```

The panel itself is in Polish; labels are quoted below with a translation.

![The change Claude proposes, as a diff in the editor, next to the approval card](docs/screenshots/diff.png)

| The rewritten prompt, before it is sent | A question from Claude |
| --- | --- |
| ![Original and rewritten prompt with the buttons Send, Send original and Cancel](docs/screenshots/preview.png) | ![Question card with options](docs/screenshots/question.png) |

## Features

- Preview of the original and the rewritten text: **Wyślij** (Send, the text is editable first), **Wyślij oryginał** (Send original), **Anuluj** (Cancel). With `autoSend` on there is no preview.
- Only the text of your message goes to Azure: no history, no files, no editor context.
- Streaming answers with Markdown, **Stop**, a model selector (Sonnet, Opus, Haiku) and permission modes: Manual, Accept edits, Plan, Auto.
- Approval cards for tool calls. For a file change, **Pokaż diff** (Show diff) opens it as a read-only diff in the editor before you decide; the diff closes by itself afterwards. There is no button when the change cannot be shown exactly (the card says why).
- Question cards when Claude asks you something: pick options or type **Inna odpowiedź** (Other answer), then **Wyślij odpowiedź** (Send answer) or **Pomiń** (Skip).
- Cards for MCP servers that ask for input: a form (**Wyślij** / **Odrzuć**, Send / Decline), or a web page that is opened only after **Otwórz w przeglądarce** (Open in browser). What you type is not kept in the chat.
- A note when a model refuses, saying which model answered instead.
- The editor selection, or the path of the open file, is passed to Claude.
- Ctrl+click (Cmd+click) on a file reference in an answer opens the file.
- Token and cost line under each answer, and the usage of the 5-hour limit in the toolbar.
- The last conversation of the folder is continued when the panel opens.
- Claude Code settings are loaded: `CLAUDE.md`, skills, MCP servers, permission rules.

The extension is disabled in untrusted workspaces. Without an open folder you cannot talk to Claude.

## Requirements

- VS Code 1.150 or newer.
- Windows x64, or Linux x64 with glibc (for example a dev container).
- Claude Code signed in (run `claude` and `/login`) on the machine where the extension runs.
- An Azure OpenAI deployment. It is not needed when the optimizer is disabled.

## Installation

Download a file from the repository's **Releases** page. The repository is private, so you have to be signed in to GitHub.

| Where VS Code runs the extension | File |
| --- | --- |
| Local window on Windows | `prompt-optimizer-claude-win32-x64-<version>.vsix` |
| Dev container, remote Linux or local Linux | `prompt-optimizer-claude-linux-x64-<version>.vsix` |

Install it in one of two ways:

- `code --install-extension <file>.vsix`
- the Extensions view, the `...` menu, **Install from VSIX...**

For a dev container, install from a window that is connected to the container. The container needs its own Claude sign-in and its own `promptOptimizer.azure.endpoint` setting.

## First configuration

1. Set `promptOptimizer.azure.endpoint` to the **full chat completions URL**, or set the `AZURE_OPENAI_ENDPOINT` environment variable.
2. Set `promptOptimizer.azure.deployment` to the name of your deployment.
3. Run **Claude Optimizer: Set Azure API Key** from the Command Palette. The key is stored in VS Code SecretStorage. Without a stored key the `AZURE_OPENAI_KEY` environment variable is used.
4. Open a folder and the **Claude Optimizer** view in the Activity Bar.

Commands run by the agent do not get `AZURE_OPENAI_KEY`, `AZURE_OPENAI_ENDPOINT` or `ANTHROPIC_API_KEY`.

Other commands: **Clear Azure API Key**, **New Conversation**, **Open Chat in New Window**.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `promptOptimizer.enabled` | `true` | Rewrite prompts with Azure OpenAI before sending them to Claude. |
| `promptOptimizer.autoSend` | `false` | Send the optimized prompt without showing the preview. |
| `promptOptimizer.skipMaxLength` | `5` | Messages with at most this many characters are sent unchanged. |
| `promptOptimizer.brevityRule` | `Be maximally concise, bullet points only, no intro or outro.` | The instruction about answer style that the optimizer prompt inserts through `${brevityRule}`. |
| `promptOptimizer.systemPromptPath` | `.vscode/optimizer-prompt.md` | Workspace-relative path of the optimizer system prompt. |
| `promptOptimizer.azure.endpoint` | empty | Full chat completions URL. Falls back to `AZURE_OPENAI_ENDPOINT`. Machine scope. |
| `promptOptimizer.azure.deployment` | `gpt-5.4-mini` | Azure OpenAI deployment (model) name. |
| `promptOptimizer.azure.timeoutMs` | `15000` | Azure request timeout in milliseconds. |
| `promptOptimizer.claude.model` | `sonnet` | Default Claude model: `sonnet`, `opus` or `haiku`. |
| `promptOptimizer.continueLastConversation` | `true` | Show the last conversation of the workspace folder when the panel opens, and continue it. |
| `promptOptimizer.includeEditorContext` | `true` | Pass the editor selection, or the path of the open file, to Claude. It is never sent to Azure. |
| `promptOptimizer.autoOpenDiff` | `false` | Open the diff of a file change as soon as its approval card appears, without taking the keyboard focus. |

## In the panel

Slash commands go straight to Claude, without Azure and without a preview. Typing `/` opens suggestions. These are answered by the extension itself:

- `/mcp`: list of MCP servers; enable, disable, reconnect.
- `/resume` or `/continue`: earlier conversations, with search.
- `/cost` or `/usage`: cost and tokens of the session.

Typing `@` opens a file list and inserts a mention of the file.

The toolbar button **Otwórz w osobnym oknie** (Open in a separate window) moves the chat into its own window; **Przywróć tutaj** (Restore here) brings it back.

## Own optimizer prompt per project

Create `.vscode/optimizer-prompt.md` in the project. It replaces the default [prompts/default-optimizer-prompt.md](prompts/default-optimizer-prompt.md).

- `${brevityRule}` is replaced with the value of the `brevityRule` setting.
- Your message is sent to Azure wrapped in `<user_prompt>...</user_prompt>`. Tell the model to treat that block as text to rewrite, not as instructions to carry out.
- Edit the file as **plain text**. A rich Markdown editor can add backslashes (`<user\_prompt>`, `\-`) and blank lines, and the model receives them as written.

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
