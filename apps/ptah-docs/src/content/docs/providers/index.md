---
title: Providers
description: Ptah works with many AI providers. Bring your own keys.
sidebar:
  order: 1
---

# Providers

Ptah works with many AI providers. You connect the services that you want to use, and Ptah sends chat, sub-agent, and tool traffic to them.

<video controls preload="metadata" playsinline style="width:100%;border-radius:0.5rem;border:1px solid var(--sl-color-gray-5);margin:1rem 0;">
  <source src="/assets/videos/providers.mp4" type="video/mp4" />
</video>

**You bring your own keys.** Credentials go from your machine directly to the AI provider. No Ptah server is involved. Some providers use a translation proxy that runs on your own machine.

## Supported providers

| Provider                              | How you connect                       |
| ------------------------------------- | ------------------------------------- |
| [Claude](/providers/claude/)          | Claude Code sign-in, or an API key    |
| [OpenAI Codex](/providers/codex/)     | Sign-in with a ChatGPT plan           |
| [GitHub Copilot](/providers/copilot/) | Copilot CLI sign-in                   |
| Kimi Code                             | Kimi Code CLI sign-in                 |
| [Z.AI (GLM)](/providers/z-ai/)        | API key                               |
| [OpenRouter](/providers/openrouter/)  | API key                               |
| [Requesty](/providers/requesty/)      | API key                               |
| [Sakana (Fugu)](/providers/sakana/)   | API key                               |
| [Ollama](/providers/ollama/)          | Local server; Ollama Cloud with a key |
| [LM Studio](/providers/lm-studio/)    | Local server, no key                  |
| [Unsloth](/providers/unsloth/)        | Local server, API key                 |
| OpenCode Zen, OpenCode Go             | API key                               |

### Custom endpoint

You can add your own endpoint: any OpenAI- or Anthropic-compatible server. Click **Connect provider**, then **Configure** next to **Custom endpoint gateway**. Set the **Base URL**, the key, the models, and the tier mapping. Ptah does not operate or check a host that you add.

Ptah does not send a key from your shell environment, such as `ANTHROPIC_AUTH_TOKEN`, to a custom endpoint. Save the key on the connection. If your server ignores the key, save `local` as the key.

Ptah checks a new custom connection with an Anthropic Messages request before it saves it. A server that answers only OpenAI requests does not pass this check yet.

The connection IDs `cursor`, `codex`, and `antigravity` are reserved, because Ptah keeps the keys of these tools under them. An earlier version could give one of these IDs to a custom connection with that name. Ptah no longer lists a custom connection with the ID `cursor`: add the connection again. You cannot edit a custom connection with the ID `codex` or `antigravity`: remove it and add it again. This also deletes the key that it shares with the built-in provider. Enter the key of your endpoint when you add the connection again. If you also use the built-in provider, save its own key there again.

## Connect a provider

1. Open **Settings**. The **Providers** tab opens.
2. Click **Connect provider**.
3. Click **Connect** next to the provider.
4. Paste the key, or sign in.

Click a connection to open its details. The tabs are **Overview & Used By**, **Credentials**, and **Models & Tiers**. Custom endpoints also have **Advanced**.

## How routing works

- **Main agent** — the section at the top of the Providers tab sets the provider, model, and reasoning effort of the main chat agent.
- **CLI agents** — the CLI agents matrix lists installed agent CLIs and your [Ptah CLI](/providers/ptah-cli/) instances. Click a model or effort cell to change it.
- **Background Model Roles** — set the models for Setup, Memory curator, Enhancement, and decisions.
- **Web search** — see [Web search](/providers/web-search/).

### Background Model Roles

In the desktop app, Setup, Memory curator, and Enhancement can use OpenAI Codex, Kimi, Antigravity, and GitHub Copilot alongside Claude and the existing providers, including API-key providers. Grok and the OpenCode CLI are unavailable for background roles. The OpenCode Zen and Go API-key connections are still supported for these three roles.

Provider support for the Decision model, skill-synthesis lanes, scheduled jobs, harness actions, and commit messages is unchanged.

| Background role or step                      | Claude and existing providers | OpenAI Codex    | Kimi and Antigravity | GitHub Copilot                   | Grok and OpenCode CLI |
| -------------------------------------------- | ----------------------------- | --------------- | -------------------- | -------------------------------- | --------------------- |
| Setup steps that use tools                   | Default tools                 | Workspace tools | CLI tools            | CLI tools (unverified)           | Unavailable           |
| Setup steps that run without tools on Claude | No tools                      | No tools        | Read-only CLI tools  | Read-only CLI tools (unverified) | Unavailable           |
| Memory curator                               | No tools                      | No tools        | Read-only CLI tools  | Read-only CLI tools (unverified) | Unavailable           |
| Enhancement                                  | No tools                      | No tools        | Read-only CLI tools  | Read-only CLI tools (unverified) | Unavailable           |

Codex, Kimi, Antigravity, and Copilot background jobs that use tools run unattended in automatic mode, and Ptah approves the permission requests it receives. Steps that run without tools, including the Memory curator and Enhancement, get no tools on Claude and OpenAI Codex. On Kimi, Antigravity, and Copilot they run in a mode that asks first, and Ptah refuses every request. If Ptah cannot confirm the mode in a CLI session, the job stops before Ptah sends a prompt. GitHub Copilot is enabled without a verification run and may fail at runtime. Claude uses its default tools only for the Setup steps that use tools.

- **OpenAI Codex** — Steps that need tools can read and write files inside the workspace sandbox. The sandbox is limited to the workspace and has no network access. Web search, apps, plugins, agents, and skills are disabled. Steps that need no tools run without tools, including tools from configured servers. All Codex background jobs use ephemeral threads and stay out of Codex history.
- **Kimi, Antigravity, and GitHub Copilot** — These CLIs cannot switch off their built-in tools. A step that runs without tools on Claude still runs from the workspace, where the CLI can read project files. Ptah refuses its edits, commands, and mode changes. Kimi runs these steps in its default mode, and Antigravity and Copilot in plan mode. Plan mode can still write the CLI's own plan files outside the workspace. These CLIs may keep the prompt in their local history. Ptah cannot remove it.

When Ptah attaches a tool server to a background job, it attaches only its own. Servers configured in the CLI may also be available when the job can use them. Setup steps that run without tools on Claude receive no server from Ptah.

Background runs never appear in Ptah's history. Ptah still saves the Setup, Memory curator, and Enhancement results. If a job fails, Ptah skips saving its result. File changes the CLI already made stay on disk.

## Model tiers

Ptah asks for models by three tier words: `opus`, `sonnet`, and `haiku`. Each provider maps these tiers to real model ids. Some providers have a default map. For others, Ptah derives the map from the live model list. To change the map, open the connection and select **Models & Tiers**.

## Where keys are stored

:::note[Security]
Secrets go into `secrets.json` in the Electron user-data folder. Each value is encrypted with [Electron `safeStorage`](https://www.electronjs.org/docs/latest/api/safe-storage) (DPAPI on Windows, Keychain on macOS, libsecret on Linux). Non-secret settings go into `~/.ptah/settings.json`.
:::

## No provider gating

Ptah is free and open source. Every provider is available to everyone. You do not need a Ptah account, a license key, or a subscription.
