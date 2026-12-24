---
title: Pi
description: Chat through the Pi coding agent with a model that you connect.
---

Pi is a coding agent that is built into the Ptah desktop app. You can use it as your main agent. It uses a model from a connection that you set up.

There is no switch to turn Pi on. Pi is ready after you save a model for it. Before that, Pi does not run.

## Set up Pi

1. Connect a provider, for example [OpenRouter](/providers/openrouter/) or Unsloth.
2. Open **Settings → Providers** and open the Pi settings.
3. Under **Runs on**, choose the connection.
4. Click **Load models**, choose a model, then click **Save Pi model**.
5. To chat with Pi, select **Use for main agent**.

Ptah asks for your permission before it sends your key to load the model list, and again before the first chat. The Pi process does not receive your key.

## Permission modes

Pi follows the permission mode of the chat.

| Mode | What Pi does |
| --- | --- |
| Full Auto | It runs tools without a permission card. |
| Manual and Auto-edit | It shows a permission card before actions that need your approval. |
| Plan Mode | It refuses actions that change something. |

In Auto-edit mode, a change in a configuration folder still shows a card, for example `.git`, `.vscode` or `.claude`. A change to an MCP configuration file also shows a card.

## Limits

- With Pi, the question cards of **New project** can show in the chat and not only on the project page.
- A rewind restores the files that Pi changed with its edit and write tools. It does not undo shell commands.
- After a rewind or a fork, the **Worked for** time of an older turn can be too long.
- If a Pi child session stops while Ptah creates its copy of the repository, start it again with a new branch name.
