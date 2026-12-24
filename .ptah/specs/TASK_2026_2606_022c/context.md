# Context

Defect: `parseFrontMatter` stored an unquoted `source_url: null` as the text "null". Citations then
showed "null", and the `?? data['url']` fallback never ran.

Fix: an unquoted `null`, `Null`, `NULL`, `~` or empty value is now absent. A quoted "null" stays text.
This covers every field read from front matter (`url`, `version`, `doc_version`, `date`, `title`).

Out of scope (not changed): status, origin, date_added and chunker label mapping; a quoted empty
value; the HTML `metaContent` empty `content=""` case; a trailing YAML comment after `null`.

Verification: focused Jest run of `extractors.spec.ts` and `knowledge-pipeline.spec.ts` (61 pass),
`tsc --noEmit` on the spec project, ESLint on the two files. Independent logic review found no defect.
