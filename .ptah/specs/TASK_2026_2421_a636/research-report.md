# Research Report - TASK_2026_2421

Decision: which official installer and sign-in command Ptah runs per CLI. Checked 2026-12-07 on vendor docs (WebFetch). Bounds: Cursor CLI not verified (see Uncertain). I did not run any installer.

## Claude Code (`claude`) - https://code.claude.com/docs/en/setup , /authentication , /cli-reference
| Item | Finding |
|---|---|
| Native install | mac/Linux/WSL: `curl -fsSL https://claude.ai/install.sh \| bash`. Windows PS: `irm https://claude.ai/install.ps1 \| iex`. Windows CMD: `curl -fsSL https://claude.ai/install.cmd -o install.cmd && install.cmd && del install.cmd` |
| Prereqs | No admin. No Node. Git for Windows is OPTIONAL (without it Claude uses its PowerShell tool). Alpine needs bash+curl. |
| Fallback | `brew install --cask claude-code`; `winget install Anthropic.ClaudeCode`; `npm install -g @anthropic-ai/claude-code@latest` (Node 22+, no sudo); apt/dnf/apk repos |
| Location | mac/Linux `~/.local/bin/claude` (symlink into `~/.local/share/claude/versions/`); Windows `%USERPROFILE%\.local\bin\claude.exe` (uninstall section). |
| PATH | Docs say "open a new terminal"; if not found, "install directory isn't on your PATH yet". Whether the installer edits PATH is not stated. Ptah should probe the known path directly. |
| Start / sign-in | `claude` opens the browser login on first launch. Also `claude auth login` (`--console`, `--sso`, `--email`) and `/login`. |
| Status | `claude auth status` (and `--text`) exists; exit codes and JSON shape are not stated in the pages I read. `claude --version`, `claude doctor` for install health. |
| Plans | Pro, Max, Ultra, Team, Enterprise, or Console account. Free claude.ai does not include Claude Code. Bedrock/Vertex/Foundry via env vars. |

## Codex (`codex`) - https://github.com/openai/codex , https://learn.chatgpt.com/docs/codex/cli , /docs/auth (developers.openai.com 308-redirects there)
| Item | Finding |
|---|---|
| Native install | mac/Linux: `curl -fsSL https://chatgpt.com/codex/install.sh \| sh`. Windows: `powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 \| iex"` |
| Prereqs | None listed. |
| Fallback | `npm install -g @openai/codex`; `brew install --cask codex`; manual GitHub Release binary. winget not mentioned. |
| Location / PATH | Not documented. |
| Start / sign-in | `codex`: first run offers "Sign in with ChatGPT" or other methods. Also `codex login` (browser), `codex login --device-auth`, `codex login --with-api-key` (stdin). |
| Status | `codex login status` (shows active auth method); `codex logout`. |
| Plans | ChatGPT Plus/Pro/Business/Edu/Enterprise, or API key (usage billing). Codex cloud needs ChatGPT sign-in. |

## Antigravity (`agy`) - https://antigravity.google/docs/getting-started?tab=cli , /docs/install?tab=cli
| Item | Finding |
|---|---|
| Native install | mac/Linux: `curl -fsSL https://antigravity.google/cli/install.sh \| bash`. Windows PS: `irm https://antigravity.google/cli/install.ps1 \| iex`. CMD: `curl -fsSL https://antigravity.google/cli/install.cmd -o install.cmd && install.cmd && del install.cmd` |
| Prereqs | None listed for the CLI. |
| Fallback | None documented. |
| Location | mac/Linux `~/.local/bin/agy`; Windows `C:\Users\<user>\AppData\Local\agy\bin` |
| PATH | Install page: script appends to the shell profile PATH unless `--skip-path`; `--skip-aliases` leaves aliases alone. The quickstart page says PATH handling is unstated. Windows behavior unconfirmed. |
| Start / sign-in | `agy`. First launch: theme, rendering mode, workspace trust. Then login: keyring token (silent) or Google OAuth / Google Cloud project; over SSH a URL plus pasted code. `/logout` in the TUI. |
| Status | None documented. API-key mode shows "Gemini API key" in the header. |
| Plans | Personal Google account (Free/Pro/Ultra), or Gemini Enterprise / Cloud project with `aiplatform.googleapis.com`, or `GEMINI_API_KEY` (set `modelProvider: gemini` in `~/.gemini/antigravity-cli/settings.json`). Workspace accounts need Gemini Enterprise. |

## GitHub Copilot CLI (`copilot`) - https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli , https://github.com/github/copilot-cli
| Item | Finding |
|---|---|
| Native install | mac/Linux only: `curl -fsSL https://gh.io/copilot-install \| bash` (or `wget -qO- ... \| bash`). No Windows script. |
| Prereqs | Windows: PowerShell (docs say 5.1 works; the repo README says v6+, a disagreement). npm route: Node 22+. |
| Fallback | Windows `winget install GitHub.Copilot`; `brew install --cask copilot-cli`; `npm install -g @github/copilot` |
| Location | Script: `$HOME/.local/bin` (non-root), `/usr/local/bin` (root); `PREFIX` overrides. Others undocumented. PATH editing not stated. |
| Start / sign-in | `copilot`; if not logged in it prompts for `/login`. Also `copilot login` (`--web-flow`, `--device-code`, `--host`). The README does not list `copilot login`; the docs.github.com auth page does. |
| Status | None for Copilot itself. Token env vars: `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN`. |
| Plans | Active Copilot subscription (or BYO model provider / Entra on Windows+macOS). Org can disable it. |

## Kimi Code (`kimi`) - https://www.kimi.com/code/docs/en/kimi-code-cli/guides/getting-started
| Item | Finding |
|---|---|
| Native install | mac/Linux: `curl -fsSL https://code.kimi.ai/kimi-code/install.sh \| bash`. Windows PS: `irm https://code.kimi.ai/kimi-code/install.ps1 \| iex` |
| Prereqs | No Node, no uv for the script. Windows: Git for Windows required before first launch (`KIMI_SHELL_PATH` for custom bash.exe). |
| Fallback | `npm install -g @moonshot-ai/kimi-code` (Node 22.19+); `pnpm add -g @moonshot-ai/kimi-code` |
| Location / PATH | Script "places `kimi` on your PATH"; directory undocumented. Data in `~/.kimi-code/`. |
| Start / sign-in | `kimi`, then `/login`: Kimi Code OAuth (device code) or Kimi Platform API key. `/logout`. |
| Status | None documented. |
| Plans | Not stated on this page (a "Membership Benefits" page exists, unread). |

## Others
- Gemini CLI: no native installer (npm, brew, MacPorts, npx only). Free and AI Pro/Ultra access moved to `agy` on 2026-06-18 (https://github.com/google-gemini/gemini-cli). Skip.
- opencode (https://opencode.ai/docs/): `curl -fsSL https://opencode.ai/v2/install | bash` (docs now describe a "v2"); Windows has no package manager or script, only a downloaded zip. Sign-in via `/connect` in the TUI.
- Cursor CLI: unverified (see below).

## Repo cross-check
- `claude-code-commands.ts`: all four commands match the official docs exactly. Gap: no winget/brew rows. `CLAUDE_CODE_NPM_INSTALL_COMMAND` lacks `@latest` (minor). Sign-in `claude` is correct; `claude auth login` and `claude auth status` exist and are better for a Sign-in button and a status probe.
- `codex-commands.ts`: npm and brew match. MISSING: the official native scripts (above), which Ptah wants. `codex login` is correct. `CODEX_SETUP_DOCS_URL` (developers.openai.com/codex/cli) now 308-redirects to learn.chatgpt.com/docs/codex/cli. `codexTerminalLoginCommand` returns null on win32.
- `connection-options.ts` 127-152: Antigravity unix and PowerShell commands match. Missing the CMD variant. The `agy` sign-in row is correct. Docs URL `antigravity.google/docs/install/` is valid; the install commands themselves are on `/docs/getting-started?tab=cli`.

## Uncertain / unverified
- Cursor CLI (`cursor-agent`/`agent`): cursor.com/docs/cli/* redirects to docs.grok.com (a Grok Build page), so I could not confirm any official Cursor installer. Not verified; do not ship.
- Whether Claude's and Codex's installers edit PATH, and Windows PATH behavior for Antigravity and Kimi: not documented. Ptah should add the known directories to the child env and probe absolute paths.
- Codex and Kimi install directories: undocumented.
- `claude auth status` exit codes/JSON; Copilot PowerShell minimum (5.1 vs 6+); Kimi plan requirements.
- Web search was unavailable (no API key), so only direct page fetches were used. Fetch summaries come from an intermediate model, not raw page text.
