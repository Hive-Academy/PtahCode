---
title: GitHub Copilot
description: Use the official GitHub Copilot CLI for chat and agent lanes in Ptah.
sidebar:
  order: 3
---

Ptah starts `copilot --acp` for main chat and for the Copilot system lane. Both use the sign-in managed by the Copilot CLI. See [GitHub’s ACP server reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server).

## Set up Copilot

1. Install or update the CLI and confirm that `copilot` is on your PATH. See [GitHub’s installation instructions](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli).
2. Launch `copilot` in a terminal, run `/login`, and follow the prompts.
3. In Ptah, open **Settings → Providers**, choose **Connect provider**, and select **GitHub Copilot**. Choose **Check again** to refresh its status.
4. Select GitHub Copilot for the main agent, then start a chat and choose a model from the CLI’s catalog. To delegate work, choose the **Copilot** system lane.

## Upgrade from the retired Copilot provider

If you used the previous GitHub Copilot integration, select GitHub Copilot again after signing in through the CLI. Start a new chat to use the native session. Previous chats remain in your history.

The Copilot-only auto-approve toggle has been removed. Copilot lane tool approvals follow the lane permission policy.

## Usage

Ptah reports the usage the CLI sends during a live ACP session. It has no pre-session Copilot quota check.

If Ptah cannot find the CLI after installation, restart Ptah so it picks up changes to PATH. If a chat reports an authentication error, run `/login` in the CLI and check the connection again in Ptah.
