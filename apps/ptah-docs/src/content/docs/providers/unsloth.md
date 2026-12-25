---
title: Unsloth
description: Local models through Unsloth Studio.
---

[Unsloth Studio](https://unsloth.ai/docs/new/studio) runs models on your own computer.

Unsloth Studio speaks the Anthropic Messages protocol. Ptah sends requests directly to `http://127.0.0.1:8888`, with no translation proxy.

## What you need

- Unsloth Studio, running on this computer.
- An API key from the Unsloth Studio settings. Unsloth Studio refuses requests without a key.

## Connect

On Linux, install and unlock a keyring before saving the API key. If Electron cannot encrypt the key, Ptah stores it in plain text. [Where credentials are stored](/getting-started/signing-in/#where-credentials-are-stored)

1. Start Unsloth Studio and load a model.
2. In Ptah, open **Settings → Providers**.
3. Select **Connect provider**, choose **Unsloth**, then select **Continue**.
4. Paste your API key and select **Continue**. Select **Verify connection**.
5. After verification succeeds, continue to **Models**, review the model choices, then continue to **Scope**.
6. Choose where to save the connection. To keep your current main agent, select **Connect only**, then **Connect provider**. To switch to Unsloth, select **Use for main agent**, then **Connect and use for main agent**.

## Use it with Pi

In the Ptah desktop app on Linux, macOS, or Windows, open the Pi model settings. Choose your Unsloth connection under **Runs on**, select **Load models**, choose a model, then select **Save Pi model**. Pi uses the saved Unsloth key. Ptah asks for your permission before it sends the key to load the model list, and again before the first chat.

On Windows arm64, a program that Pi started can continue to run after you close the chat. If this occurs, close the program in Task Manager.

## Cost

Local models have no provider fee.

## Troubleshooting

- **"Unauthorized"** — the key is wrong or revoked. Make a new key in Unsloth Studio and paste it again.
- **No models or no connection** — start Unsloth Studio and check that it uses port 8888.
