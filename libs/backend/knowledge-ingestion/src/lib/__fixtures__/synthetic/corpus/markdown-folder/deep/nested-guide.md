---
title: Tuning the ranker
date: 2025-11-20
version: 1.9
origin: third-party
---

# Tuning the ranker

The ranker fuses a lexical score and a vector score. The weights move with the
length of the query: a short query leans lexical, a long one leans semantic.

## Choosing k

The fusion constant flattens the contribution of deep ranks. A small k makes
the top of each list dominate; a large k lets a row that places in both lists
at middling ranks outrank a row that tops one list.

> This document is version 1.9 and describes the previous weighting. The
> current behaviour is in the API reference.
