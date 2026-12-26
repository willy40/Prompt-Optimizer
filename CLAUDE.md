# Claude with Prompt Optimizer

VS Code extension: prompt -> Azure OpenAI rewrite -> preview -> Claude Agent SDK. The specification is in [SPEC.md](SPEC.md).

## Commands

- `npm run typecheck`
- `npm test`
- `npm run build` (bundles to `dist/`)
- `npm run package:win`, `npm run package:linux` (typecheck, tests, production build, `.vsix`); the Linux one is for dev containers
- `.github/workflows/build.yml`: build and test on every push and pull request; a new `version` in `package.json` pushed to `main` publishes release `v<version>` with both `.vsix` files

## Folders

```
src/types/       shared contracts (lead)
src/shared/      small helpers used by several areas (lead)
src/extension.ts activation and wiring (lead)
src/optimizer/   rewrite step (subagent: optimizer)
src/agent/       Claude Agent SDK (subagent: agent)
src/panel/       webview host side and flow (subagent: ui)
src/webview/     browser code (subagent: ui)
media/           CSS and icons (subagent: ui)
prompts/         default optimizer prompt (subagent: optimizer)
test/<owner>/    tests of each subagent
```

## Contracts (`src/types/`)

- `optimizer.ts`: `PromptOptimizer`, `AzureKeyStore`, `OptimizeOutcome`
- `agent.ts`: `AgentSession`, `AgentEvent`, `PermissionBroker`
- `webview.ts`: `HostMessage`, `WebviewMessage`

Import from `../types`. These files contain types only, with no imports of `vscode`, the SDK, Node or the DOM.

## Ownership

Each subagent (model: sonnet) writes only inside its own paths and reads anything.

| Subagent | Owns | Implements | Must not |
| --- | --- | --- | --- |
| optimizer | `src/optimizer/`, `prompts/`, `test/optimizer/` | `PromptOptimizer`, `AzureKeyStore`, skip rules, system prompt loading | import the SDK or panel code |
| agent | `src/agent/`, `test/agent/` | `AgentSession`, SDK events to `AgentEvent`, `canUseTool` to `PermissionBroker`, environment filtering | import `vscode` or any UI code |
| ui | `src/panel/`, `src/webview/`, `media/`, `test/ui/` | webview provider, preview flow, `PermissionBroker`, approval cards | call Azure or the SDK directly |

Rules:

- The three areas never import each other. They meet only through `src/types/` and `src/shared/`; `src/extension.ts` wires them.
- Only the lead edits `src/types/`, `src/shared/`, `src/extension.ts`, `package.json`, `tsconfig*.json`, build config, `SPEC.md` and `CLAUDE.md`. A subagent that needs a change there stops and reports it.
- `src/optimizer/` may use `vscode` types only for `SecretStorage` and configuration, injected from outside, so tests run in plain Node.
- A subagent reports done only when `npm run typecheck` and its tests pass.
