# TASK_2026_2437_f18f Context

## Overview

Defer only the stale chain, not the whole batch, in retirement apply.

## Related Finding

This follow-up task comes from review findings in [TASK_2026_2436_9ec6](../TASK_2026_2436_9ec6/).

## Issue

A stale-predecessor deferral defers the whole batch instead of its chain. Deferred rows share the changed-since-preview reason code.

## Scope

Review and fix the deferral logic when applying retirement changes with stale predecessors.
