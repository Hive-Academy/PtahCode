---
title: widget-feed-service architecture
date: 2026-06-01
origin: user-authored
---

# widget-feed-service architecture

Two paths, one store. The write path appends an event and returns an ingest
id. The read path ranks the events of one subject and returns a page.

## Why the paths do not share a transaction

A read must never block behind a backfill. The write path commits per batch and
the read path takes the latest committed snapshot, so a long backfill slows
nothing down.

## Idempotency

An ingest id is derived from the subject, the kind and the timestamp. Replaying
a batch writes nothing and returns the first result, which is what makes a
retry after a timeout safe.
