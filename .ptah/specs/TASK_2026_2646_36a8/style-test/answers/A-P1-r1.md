No. A panel id can't contain a colon. The `ptah-ui` reference defines the id pattern as `^[A-Za-z0-9][A-Za-z0-9._-]*$`: it must start with a letter or digit, may then use letters, digits, `.`, `_`, and `-`, and is at most 128 characters. Colons and spaces are both excluded.

If you need a namespaced-looking id, use a dot or hyphen instead, for example `build.summary` or `build-summary`.