---
title: Damaged capture
date: not-a-date
origin: unknown
---

# Damaged capture

This file is deliberately broken, to prove extraction degrades instead of
throwing: a stray control byte follows this colon:

An unterminated fence opens here and never closes:

```sql
SELECT * FROM widget WHERE
Ã( ¡

The bytes above are invalid UTF-8 continuation sequences.
