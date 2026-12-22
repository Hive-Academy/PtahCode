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

1. Start Unsloth Studio and load a model.
2. In Ptah, open **Settings → Providers**.
3. Click **Connect provider**, then **Connect** next to **Unsloth**.
4. Paste your API key.

Ptah stores the key in encrypted storage.

## Use it with Pi

The Pi settings list **Unsloth** under **Runs on**. Pi uses the same key. Ptah asks for your permission before Pi uses it for the first time.

## Cost

Local models have no provider fee.

## Troubleshooting

- **"Unauthorized"** — the key is wrong or revoked. Make a new key in Unsloth Studio and paste it again.
- **No models or no connection** — start Unsloth Studio and check that it uses port 8888.
