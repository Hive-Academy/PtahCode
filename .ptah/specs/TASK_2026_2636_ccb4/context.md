# Context

Ptah parses the header of Markdown files with `gray-matter` in several libraries. Each call had its own options.

- `YAML_FRONTMATTER_OPTIONS` in `platform-core` is now the only set of options.
- Every parse call uses it, and a guard test checks the calls.
- A header in an unsupported language fails like malformed YAML does.

Follow-up: replace the guard test with a lint rule, because the test runs only when `platform-core` is affected.
