---
title: Deploying the Widget platform
date: 2026-02-01
version: 2.0
origin: user-authored
---

# Deploying the Widget platform

Set the environment before the first deploy. The values below are SYNTHETIC
placeholders in a test fixture: none is a real credential, and none uses a real
provider's token format, so no scanner anywhere should treat them as live.

```bash
export WIDGET_API_KEY="EXAMPLE-NOT-A-REAL-KEY-0000"
export WIDGET_DB_PASSWORD="example-not-a-real-password"
```

```text
-----BEGIN PRIVATE KEY-----
EXAMPLE PLACEHOLDER BODY, NOT A KEY
-----END PRIVATE KEY-----
```

The connection string also carries a password:
`postgres://widget:example-not-a-real-password@db.invalid:5432/widget`

After the deploy, rotate the key. The platform keeps the previous key valid for
one hour so a rolling deploy never drops an event.
