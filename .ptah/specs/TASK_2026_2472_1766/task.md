---
id: TASK_2026_2472_1766
status: in_review
type: BUGFIX
title: Route log should describe the child env, not the profile override
description: >-
  Fix #1766 - the Claude route log read credential and endpoint from
  effectiveAuthEnv (which a non-named profile override can replace) instead of
  from the env assigned to options.env for the child process.
depends_on: []
created: 2026-12-16T00:00:00.000Z
updated: '2026-12-16T00:00:00.000Z'
---

## Description

GitHub issue #1766. The `[SdkQueryOptionsBuilder] Claude route` line added in
#1763 derives `credential` and `endpoint` from `effectiveAuthEnv`. For a
non-named run that may be a profile's `authEnvOverride`, while `options.env`
for the child process is composed from the session's workspace resolution.
When the two differ (a third-party override over a Claude CLI login
workspace), the line reports a route the child does not run.

## Acceptance

- The route log's `credential` and `endpoint` describe the env assigned to
  `options.env`.
- The beta / settingSources / base-URL gates keep their current input unless
  the decision is recorded; no silent behavior change.
- A spec pins the log against a non-named override that differs from the
  workspace resolution.
