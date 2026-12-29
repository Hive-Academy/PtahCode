---
id: claude-cli-auth-scope
status: done
type: BUGFIX
title: "Claude CLI login fails with \"Anthropic API key is not configured\""
depends_on: []
created: "2026-12-11T20:57:14+02:00"
updated: "2026-12-11T20:57:40+02:00"
description: "Allow Claude CLI chat sessions to use CLI authentication without an Anthropic API key."
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

# Task: Claude CLI login fails with "Anthropic API key is not configured"

**Status:** in_review  
**PR:** https://github.com/Hive-Academy/PtahCode/pull/1757  
**Type:** BUGFIX  
**Branch:** fix/claude-cli-auth-scope

## Symptom

In Electron v2.1.1, every chat message of a Claude CLI login fails with
"Message delivery failed. Anthropic API key is not configured."

## Root cause

`ActiveProviderResolver.toActiveAuth` names both `apiKey` and `claudeCli`
as provider `anthropic`. The per-scope env resolver (`ProviderEnvResolver`,
#1715) tells the two apart by provider id alone: `anthropic` means "inject
the stored API key" and only `claudeCli` means "empty env, the CLI's own
credential store". The chat scope (`SdkQueryOptionsBuilder.build`) and the
one-shot scope (`SdkQueryRunner.resolveOneShotProviderEnv`) passed
`resolveActiveAuth*().providerId` straight through, so a CLI login resolved
as direct Anthropic.

- No stored API key: the launch throws `ProviderAuthError`.
- A stored API key: the session bills the key instead of the CLI login.

Introduced by 466a4c8196 and ce220c977f. No spec passed the active-auth
reader to either harness, so the tests exercised only the heuristic fallback.

## Fix

`authScopeProviderId(active)` maps auth method `claudeCli` to provider id
`claudeCli`; both scope builders use it.

A one-shot that carries its own snapshot (`auth.providerId`, from the
harness and the background roles) names a CLI login as `anthropic` with
blanked credential slots. `explicitOneShotProviderId` maps that override to
`claudeCli` in the runner, so every caller is covered.
