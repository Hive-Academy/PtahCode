# External API Surface & Sync Patterns for Pluggable Task Sources

> **Date**: 2026-12-06
> **Decision Supported**: Selecting the external API integration strategy, canonical task mapping, conflict/sync architecture, and TypeScript adapter contract for Ptah's pluggable task source layer — supporting **GitHub Issues + Projects v2** first, followed by **ClickUp**, **Jira Cloud/Data Center**, **Plane**, and **Linear** — while keeping local `.ptah/specs/<TASK_ID>/task.md` files as the agent-readable source of truth.
> **Verification Labels**:
> - **[Verified]** — Directly backed by official API documentation, repository sources, or the two permitted local files.
> - **[Inferred]** — Architectural synthesis, tradeoff analysis, or Ptah-specific consequence derived from verified facts.
> - **[Unknown]** — Could not be confirmed from primary documentation during this pass; requires runtime verification.
>
> **Search Tool Note**: `ptah_web_search` returned `missing-api-key` (Tavily not configured in Ptah Settings); native `search_web` was used as fallback per lane policy.

---

## Local Context & Codebase Constraints

Two permitted workspace files define Ptah's existing local carrier and GitHub client conventions:

1. **Task Carrier (`libs/backend/task-specs/src/lib/task-frontmatter.ts`) [Verified]**:
   - **Frontmatter schema (`TaskFrontmatterSchema`, lines 34–69)**: `id`, `status` (essential; `backlog | in_progress | in_review | blocked | done | cancelled`, the six values of `TASK_STATUSES`; there is no `ready`, and a carrier with any other status is excluded as `invalid_status`), `type`, `title` (essential), `description`, `assignee`, `depends_on`, `executor`, `labels`, `estimate`, `parent`, `duplicates`, `relates_to`, `claim`, `created`, `updated`, `status_inferred`.
   - **Folder identity invariant (lines 8, 467, 511)**: The directory name under `.ptah/specs/` is canonical (`id: folderName`) and `parent` must be a single path segment (`isSingleTaskPathSegment`). External IDs (e.g., `owner/repo#42`, `PROJ-123`) **cannot** replace local folder IDs without breaking path safety and existing skill assumptions **[Inferred]**.
   - **Lenient parsing (lines 4–8, 415–493)**: `parseTaskFile` never throws past its boundary; only `status` and `title` gate inclusion. Invalid metadata degrades to `validationIssues` warnings while keeping the task on the board.
   - **Byte-preserving frontmatter rewrites (`updateFrontmatter`, lines 557–607)**: Splices only the YAML frontmatter block, preserves UTF-8 BOM, CRLF, and the Markdown body byte-for-byte, and supports explicit key deletion via `options.remove` (since `js-yaml` throws on `undefined`). Sync writers **must** route through `updateFrontmatter` so periodic pulls do not corrupt bodies or accumulate blank lines **[Inferred]**.
   - **Sibling docs (`context.md`, `research-report.md`, `implementation-plan.md`, etc.)**: Remain local-only agent artifacts; external trackers have no structured equivalent **[Inferred]**.

2. **Existing GitHub Client (`libs/backend/review-github/src/lib/github-review.adapter.ts`) [Verified]**:
   - Uses native `fetch` (no Octokit dependency) against `https://api.github.com` (`X-GitHub-Api-Version: 2022-11-28`, `Accept: application/vnd.github+json`) and `POST https://api.github.com/graphql` (lines 80, 183–189, 341–345).
   - Already implements `If-None-Match` / `ETag` conditional requests returning `{ notModified: true }` on HTTP `304` (lines 170–195, 244–247), Link-header `rel="next"` and GraphQL cursor pagination with cycle guards and `MAX_PAGES = 100` (lines 71, 88–98, 408–412), Zod response parsing (`safeParse`), `MAX_BYTES = 10 MiB`, 15 s `AbortController` timeouts, 3-attempt exponential backoff with jitter on 5xx/network errors, and token lookup via `this.secrets.get(...)` (lines 171, 332).
   - **Local consequence [Inferred]**: The GitHub task-source adapter can share the same zero-Octokit HTTP/GraphQL transport, ETag helper, Zod validation pattern, and Electron secret-store token injection.

---

## 1. GitHub (Issues REST/GraphQL & Projects v2)

### 1.1 Issues REST & GraphQL API

- **CRUD & State Reasons [Verified]**:
  - Create: `POST /repos/{owner}/{repo}/issues`; Update/Close/Reopen: `PATCH /repos/{owner}/{repo}/issues/{issue_number}`.
  - `state` is binary (`"open"` | `"closed"`). `state_reason` refines transitions: `"completed"`, `"not_planned"`, `"duplicate"` (with `duplicate_issue_id`), `"reopened"`, or `null`.
  - Incremental listing: `GET /repos/{owner}/{repo}/issues?state=all&since=<ISO-8601>&sort=updated&direction=asc&per_page=100`. Note: GitHub's REST `/issues` endpoint also returns pull requests; adapters must filter out items containing a `pull_request` object **[Verified]**.
- **Labels & Milestones [Verified]**:
  - `labels` is a string array on create/update.
  - `milestone` accepts an integer milestone `number` (or `null` to clear); managed via `GET/POST /repos/{owner}/{repo}/milestones`.
- **Sub-Issues (Hierarchy) [Verified]**:
  - Dedicated REST endpoints: `GET /repos/{owner}/{repo}/issues/{issue_number}/sub_issues`, `POST /repos/{owner}/{repo}/issues/{issue_number}/sub_issues` (body: `sub_issue_id`, optional `replace_parent: true`), and `GET /repos/{owner}/{repo}/issues/{issue_number}/parent`. Issue responses include `sub_issues_summary`.
  - **Constraints [Verified]**: Max **100** direct sub-issues per parent, max **8** levels of nesting, and parent/child repositories must share the **same owner**. Requires `Issues: write` repository permission.
- **Issue Types [Verified]**:
  - Organization-wide classification queried via `GET /orgs/{org}/issue-types` and set on issues. **Constraint**: Organization-level feature; unavailable on personal user-owned repositories **[Verified]**.
- **Dependencies (`depends_on`) [Unknown / Partial]**:
  - While GitHub has historically relied on Markdown tasklists / body mentions (`Blocked by #123`) and added sub-issues for hierarchy, whether a GA REST/GraphQL endpoint for typed issue blocking dependencies is generally available across all repos was not confirmed in primary docs during this pass (**[Unknown]**; fallback is body-link parsing or label/metadata).

### 1.2 Projects v2 (GraphQL Primary + Growing REST API)

- **API Surface [Verified]**:
  - **GraphQL (`POST https://api.github.com/graphql`)** is the primary, full-featured API for Projects v2.
  - **REST (`https://docs.github.com/en/rest/projects`)** has expanded to cover core operations (listing org/user projects, fields, items, draft items, adding/deleting items, updating field values), though schema configuration and complex multi-field reads remain GraphQL-first **[Verified]**.
- **Single-Select Status, Iteration & Custom Fields [Verified]**:
  - Field values (text, number, date, single-select, iteration) are updated via the `updateProjectV2ItemFieldValue` mutation.
  - **Node-ID indirection [Verified]**: Updating a Single-Select field (including `Status`) or Iteration field requires opaque internal IDs (`projectId`, `itemId`, `fieldId`, plus `singleSelectOptionId` or `iterationId`) rather than display strings. The adapter must cache the project's `ProjectV2.fields` schema (field IDs and option/iteration maps) and refresh on schema-mismatch errors **[Inferred]**.
- **Critical Sync Gotcha — Board Edits Do NOT Bump Issue `updated_at` [Verified]**:
  - Changing a Projects v2 field (e.g., dragging an issue from *In Progress* to *In Review*) updates `ProjectV2Item.updatedAt`, **not** the underlying Issue's `updated_at`, and does not appear on the issue's REST timeline.
  - Furthermore, GraphQL `ProjectV2.items` does **not** support a server-side `updatedAt > since` filter (only `orderBy: POSITION` / cursor pagination) **[Verified]**.
  - **Local consequence [Inferred]**: Polling `GET /repos/{owner}/{repo}/issues?since=...` alone will **silently miss** Projects v2 status moves! Without org webhooks, Ptah must run a lightweight periodic GraphQL sweep of `ProjectV2.items` (fetching only `id`, `updatedAt`, `fieldValueByName(name: "Status")`, and `content { ... on Issue { number updatedAt } }`) to detect board-side changes.

### 1.3 Webhooks vs Polling for an Electron Desktop App

- **Relevant Webhook Events [Verified]**:
  - `issues` (repository or organization webhooks): opened, edited, closed, reopened, labeled, assigned, etc.
  - `projects_v2_item` (added, edited, archived, converted, deleted): **organization-owned projects only**; requires an organization webhook or a GitHub App with `Projects: Read` org permission. **Personal user accounts cannot receive `projects_v2_item` webhooks** **[Verified]**.
- **Conditional Requests & Polling [Verified]**:
  - REST `GET` endpoints return `ETag`; sending `If-None-Match` yields `304 Not Modified` when unchanged, and **authenticated `304` responses do not count against the 5,000 req/hr primary rate limit**.
  - ETags do **not** apply to GraphQL `POST /graphql` queries.
- **Desktop App Delivery Options (No Public HTTP Endpoint)**:

| Option | How It Works | Pros | Cons / Blockers | Fit for Ptah **[Inferred]** |
| --- | --- | --- | --- | --- |
| **1. Adaptive Polling (REST ETag + GraphQL sweep)** | Poll `/issues?since=...` with `If-None-Match` (free on 304); sweep Projects v2 items on a slower interval (e.g., 60–180 s) when app is active. | Zero cloud infra; works offline, behind NAT/VPN, and on personal user-owned repos/projects; reuses `review-github` ETag pattern. | 15–120 s latency; Projects v2 sweep consumes GraphQL points proportional to board size. | **Recommended default (P1)** |
| **2. GitHub App + Hosted Relay (SSE/WS)** | Ptah-operated relay receives signed webhooks and pushes invalidation hints to Electron over WebSocket/SSE. | Near real-time (~1–2 s); avoids Projects v2 sweep waste on large org boards. | Requires hosted relay infra, tenant auth, org-admin App install; still **cannot** deliver webhooks for user-owned Projects v2 **[Verified]**. | Optional future accelerator for teams |
| **3. `gh webhook forward`** | CLI opens stream via `webhook-forwarder.github.com` to `localhost`. | Zero custom server. | **Unsuitable for production [Verified]**: officially dev/testing only; **one active forwarder per repo/org** (`Hook already exists` conflict); requires `admin:org_hook` for orgs; does not forward GitHub App webhooks; breaks on some GHES versions (`HTTP 422`). | **Do not use** |

### 1.4 Rate Limits & Authentication

- **Rate Limits [Verified]**:
  - **REST primary**: `5,000 req/hr` (PAT, OAuth, GitHub App user-to-server); up to `15,000 req/hr` (eligible GHEC org-owned Apps); `1,000 req/hr/repo` (`GITHUB_TOKEN`); `60 req/hr` unauthenticated. Headers: `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`.
  - **GraphQL primary**: `5,000 points/hr` (standard), up to `10,000 points/hr` (GHEC org-owned Apps); query `rateLimit { cost limit remaining resetAt }`.
  - **Secondary (shared across REST & GraphQL)**: max `100` concurrent requests; `900 points/min` (REST) / `2,000 points/min` (GraphQL); `80` content-creation requests/min (`500/hr`). Exceeding returns `403`/`429` with `Retry-After`.
- **Auth Comparison [Verified]**:
  - **`gh auth token` (GitHub CLI OAuth token)**: Fast onboarding (`gh auth login` defaults to `repo`, `read:org`, `gist`; requires `gh auth refresh -s project` for Projects v2). Caveats: shares rate limit with the user's CLI; blocked on orgs enforcing **OAuth App access restrictions** until an org owner approves `gh`; coarse scopes.
  - **Fine-Grained PAT**: Least-privilege repo (`Issues: R/W`) and org (`Projects: R/W`) scoping; bypasses OAuth App restrictions once approved by org PAT policy. **Critical limitation [Verified]**: Fine-grained PATs **cannot access user-owned Projects v2** — user-owned projects require a Classic PAT (`project` scope) or `gh` OAuth token.
  - **GitHub App (User-to-Server OAuth / Installation Token)**: Highest org governance compatibility, fine-grained permissions, higher GHEC rate limits, and webhook support. Requires App registration/maintenance and org admin approval.
  - **Local consequence [Inferred]**: Support a pluggable GitHub credential provider: (1) Ptah secret-store PAT (already used by `review-github`), (2) optional `gh auth token` import/probe with scope check, and (3) GitHub App later if relay/org features are added. Warn users explicitly if they configure a fine-grained PAT against a user-owned Project v2.

### 1.5 Linking Local `TASK_ID` to a GitHub Issue

| Mechanism | Pros | Cons | Recommendation **[Inferred]** |
| --- | --- | --- | --- |
| **Hidden HTML comment in issue body** (`<!-- ptah:task-id=TASK_2026_2411_9a3b -->`) | Invisible in GitHub Markdown UI; works on all user & org repos without Projects v2; acts as idempotency/recovery anchor after crashes. | Users editing raw Markdown can accidentally strip it; searching by comment requires Search API (stricter rate limit). | **Use as secondary remote anchor**, paired with local SQLite/JSON mapping table. |
| **Projects v2 Text custom field** (`Ptah ID`) | Structured, visible in table views, cannot be accidentally edited in issue body. | Requires Projects v2 + write permission to create fields; still not directly query-filterable in `ProjectV2.items`. | Optional mirror when user enables Projects v2 field mapping. |
| **Label** (`ptah:TASK_...`) | Filterable via REST `labels=`. | Unbounded label proliferation (1 label per task) pollutes repo UI. | **Avoid.** |

---

## 2. ClickUp, Jira Cloud / Data Center, Plane, and Linear

### 2.1 ClickUp (API v2)

- **Auth [Verified]**: Personal API Token (`pk_...`, sent raw in `Authorization: pk_...` — **no `Bearer` prefix**) or OAuth 2.0 (`https://app.clickup.com/api`, token exchange `POST https://api.clickup.com/api/v2/oauth/token`, `Authorization: {access_token}`).
- **Object Model [Verified]**: Workspace (Team) → Space → Folder → List → Task. Tasks support `parent` (subtask, must reside in the same List), `dependencies` (`waiting_on` / `blocking`), `linked_tasks` (`links_to`), `tags`, `assignees`, `points` / `time_estimate`, and custom task types.
- **Status / Workflow Model [Verified]**: Custom statuses configurable per Space/Folder/List, each belonging to one of **4 fixed status types**: `open` (required single starting status), `custom` (active/intermediate stages), `done` (finished but remains visible; clears dependencies), and `closed` (completed/archived from default views). Note: `GET` tasks excludes `closed` unless `include_closed=true`.
- **Custom Fields [Verified]**: First-class per List/Folder/Space; returned as `custom_fields[]` (`id`, `name`, `type`, `value`). Unset checkboxes may return `null` rather than `false`.
- **Webhooks [Verified]**: Events include `taskCreated`, `taskUpdated`, `taskStatusUpdated`, `taskDueDateUpdated`, etc. Payloads include `history_items[]` with `before`/`after` values. Official deduplication key: `{{webhook_id}}:{{history_item_id}}`.
- **Rate Limits [Verified]**: Per token, scaled by Workspace plan: **100 req/min** (Free Forever / Unlimited / Business), **1,000 req/min** (Business Plus), **10,000 req/min** (Enterprise / Enterprise Plus). HTTP `429` with `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`.
- **Incremental Sync [Verified]**: `GET /api/v2/list/{list_id}/task` or `GET /api/v2/team/{team_id}/task` supports `date_updated_gt` / `date_updated_lt` in **Unix milliseconds** plus `include_closed=true` and `subtasks=true`. Offset pagination via `page=0,1,2...` (100 tasks/page) with `last_page` boolean. Deleted/trashed tasks are omitted from standard list queries (no tombstone stream in polling — requires periodic ID reconciliation or webhook).
- **Self-Hosted [Verified]**: None (SaaS-only).

### 2.2 Jira Cloud (REST API v3) & Jira Data Center

- **Auth [Verified]**:
  - **Jira Cloud**: Basic Auth with `email:api_token` (user-bound; breaks if user leaves) or **OAuth 2.0 (3LO)** (`https://auth.atlassian.com/authorize`, `POST https://auth.atlassian.com/oauth/token`, requests sent to `https://api.atlassian.com/ex/jira/{cloudId}/rest/api/3/...` with `Authorization: Bearer <token>`, scopes e.g. `read:jira-work`, `write:jira-work`, `manage:jira-webhook`).
  - **Jira Data Center (Self-Hosted)**: Native user **Personal Access Tokens (PATs)** against custom self-hosted base URLs, typically using REST API **v2** (plain text / wiki markup rather than ADF).
- **Object Model [Verified]**: Project → Issue (typed via `issuetype`: Epic, Story, Task, Bug, Subtask). Modern Cloud uses unified `fields.parent` for both Subtask→Issue and Issue→Epic hierarchy. Links use `POST /rest/api/3/issueLink` (`type.name`, `inwardIssue`, `outwardIssue`) for `Blocks`, `Relates`, `Duplicate`, etc.
  - **Rich Text Gotcha [Verified]**: Jira Cloud REST **v3** requires **Atlassian Document Format (ADF)** JSON trees for `description` and `comment` bodies (not Markdown!). Ptah needs a bidirectional Markdown ↔ ADF converter (lossy for tables/code-block edge cases) or must use v2 where supported **[Inferred]**.
- **Status / Workflow Model [Verified]**: Highly customizable directed-graph workflows per project & issue type. You **cannot** directly `PUT` `fields.status` — you must query `GET /rest/api/3/issue/{id}/transitions` to find a permitted transition ID, then `POST /rest/api/3/issue/{id}/transitions` (some transitions require screen fields!). Every status belongs to one of **3 fixed `statusCategory` keys**: `new` (To Do), `indeterminate` (In Progress), and `done` (Done).
- **Custom Fields [Verified]**: Globally/project-scoped fields referenced by opaque IDs (`customfield_10014`, etc., including Story Points — whose ID varies per Jira instance!). Discoverable via `GET /rest/api/3/field`.
- **Webhooks [Verified]**: Static admin webhooks or dynamic REST webhooks (`POST /rest/api/3/webhook` with `jqlFilter`, events `jira:issue_created`, `jira:issue_updated`, `issuelink_created`). **Constraints**: Dynamic OAuth 3LO webhooks allow only **one listener URL per app** and **expire after 30 days** unless extended via `PUT /rest/api/3/webhook/refresh` (3-month inactive grace period).
- **Rate Limits [Verified]**: Jira Cloud enforces **points-based hourly tenant/app quotas** (weighted by query complexity, tiered by Standard/Premium/Enterprise; exact per-tier numeric ceilings are **[Unknown]** — not confirmed from primary table in this pass). Returns HTTP `429` with `Retry-After`. Jira Data Center uses admin-configured instance throttling, not Cloud's point matrix.
- **Incremental Sync [Verified]**: Legacy `/rest/api/3/search` is deprecated in favor of **Enhanced Search `GET/POST /rest/api/3/search/jql`** with `jql=project = PROJ AND updated >= "YYYY-MM-DD HH:mm"` and cursor pagination via `nextPageToken`. **Critical gotcha [Verified]**: `/rest/api/3/search/jql` defaults to returning **only issue IDs** unless `fields=...` is explicitly passed, and runs on **eventual consistency** (JSIS). Deleted issues disappear from JQL results (no tombstone flag).

### 2.3 Plane (Cloud & Self-Hosted)

- **Auth [Verified]**: Personal Access Token via `X-API-Key: <token>` header, or OAuth 2.0 `Authorization: Bearer <token>`.
- **Base URL & Self-Hosted [Verified]**: Cloud: `https://api.plane.so/api/v1/workspaces/{slug}/projects/{project_id}/work-items/`. Self-hosted (Docker/Kubernetes: Postgres + Redis + RabbitMQ + S3): `https://{custom-host}/api/v1/...`.
- **Object Model [Verified]**: Workspace → Project → Work Item (formerly Issue). Supports `parent` (UUID), `labels`, `assignees`, `estimate_point`, `priority`, `start_date`/`target_date`, `modules`, `cycles`, and relations (blocking, blocked by, relates to, duplicate). Supports `?expand=state,assignees,parent` and `?fields=...` independently.
- **Status / Workflow Model [Verified]**: Custom project states, each belonging to **5 fixed system `state_group` values**: `backlog`, `unstarted`, `started`, `completed`, `cancelled`. (Closest native match to Ptah's statuses!)
- **Custom Fields [Verified]**: Work Item Types & Custom Properties exist in both Community Edition (project-scoped) and Enterprise/Commercial (workspace-level types). **Limitation [Verified]**: Native `order_by` allowlists built-in fields only and does not natively sort by custom properties; query-level filtering on custom properties is limited.
- **Webhooks [Verified]**: Workspace webhooks with secret signing key (CSV download on creation) and PQL filtering (including `state_group`).
- **Rate Limits [Verified]**: Plane Cloud: **60 req/min per API key** (HTTP `429`, tightest limit of all five platforms!). Self-hosted CE: no fixed 60 req/min cap; operator-configurable.
- **Incremental Sync [Partial / Unknown]**: Uses cursor pagination (`?cursor=20:1:0` on `/work-items/`). Work items expose `created_at`, `updated_at`, `completed_at`, `archived_at`, and `order_by` supports built-in fields like `updated_at`; however, whether a direct `updated_at__gt` / `since` query filter exists in public v1 REST docs was not confirmed (**[Unknown]** — fallback is ordering by `-updated_at` and stopping once cursor items predate `sinceIso`).

### 2.4 Linear (GraphQL API)

- **Auth [Verified]**: Single endpoint `https://api.linear.app/graphql`. Personal API Key (`Authorization: <API_KEY>` — **no `Bearer` prefix**) or OAuth 2.0 (`Authorization: Bearer <ACCESS_TOKEN>`).
- **Object Model [Verified]**: Team → Issue (`identifier` e.g. `ENG-123`, `title`, `description` in Markdown, `assignee`, `labels`, `estimate` numeric, `priority`, `parent` sub-issue, `project`, `cycle`). First-class `IssueRelation` (`blocks`, `blockedBy`, `related`, `duplicate`). Soft deletes/archival exposed via `archivedAt` (`DateTime?`) and `trashed` (`Boolean`) when querying with `includeArchived: true`.
- **Status / Workflow Model [Verified]**: Custom `WorkflowState` per team, categorized into **6 fixed semantic `type` values**: `triage`, `backlog`, `unstarted`, `started`, `completed`, `canceled`.
- **Custom Fields [Verified]**: Linear **intentionally does not support generic custom fields** on issues; relies on Label Groups, Projects, Milestones, and Estimates.
- **Webhooks [Verified]**: Real-time `POST` notifications for issues, comments, states, etc., signed with `Linear-Signature` header and carrying delivery IDs for deduplication.
- **Rate Limits [Verified]**: Dual request + GraphQL complexity model:
  - Requests: **2,500 req/hr** (Personal API Key), **5,000 req/hr** (OAuth apps), **600 req/hr** (unauthenticated). *(Note: older third-party guides cite 1,500 req/hr; current Linear docs report 2,500 / 5,000 — verify `X-RateLimit-Requests-Limit` dynamically at runtime.)*
  - Complexity: single-query cap **10,000 points**; hourly budget ~**2M–3M points/hr** (scalars `0.1`, objects `1`, connections multiply by page size, default `50`). Headers: `X-RateLimit-Requests-*`, `X-Complexity`, `X-RateLimit-Complexity-*`.
- **Incremental Sync [Verified]**: Best-in-class among the five: GraphQL `issues(filter: { updatedAt: { gt: $since } }, includeArchived: true, first: 50, after: $cursor)` ordered by `updatedAt`, cleanly surfacing `archivedAt`/`trashed` tombstones.
- **Self-Hosted [Verified]**: None (SaaS-only).

---

## 3. Normalized Task Model & Status Mapping

### 3.1 Canonical Field Mapping Table

Legend: **Direct** = 1:1 native field | **⚠️ Lossy** = impedance mismatch or encoding workaround | **Local-only** = stays in `.ptah/specs/` and is not pushed.

| Ptah Field (`task.md`) | GitHub (Issues + Projects v2) | ClickUp (v2) | Jira Cloud (v3) / DC (v2) | Plane (v1) | Linear (GraphQL) | Lossy / Mapping Notes **[Inferred]** |
| --- | --- | --- | --- | --- | --- | --- |
| `id` (folder name) | Local index + `<!-- ptah:id=... -->` in body (opt. Project text field) | Local index + custom field or description marker | Local index + custom field / issue property | Local index + description marker / custom prop | Local index + description marker (no custom fields) | **⚠️ Lossy**: External IDs (`#42`, `PROJ-9`) are remote-assigned; Ptah folder name stays authoritative locally. |
| `title` | `issue.title` (Direct) | `task.name` (Direct) | `fields.summary` (Direct) | `work_item.name` (Direct) | `issue.title` (Direct) | Direct across all 5 (watch provider length limits, e.g., Jira summary 255 chars). |
| `description` / body | `issue.body` (Markdown) | `task.markdown_description` | `fields.description` (**ADF JSON** on v3; wiki on DC v2) | `description_html` (HTML) | `issue.description` (Markdown) | **⚠️ Lossy** on Jira (Markdown ↔ ADF) & Plane (Markdown ↔ HTML). Also separate `task.md` summary vs sibling docs (`context.md`). |
| `type` (e.g., FEATURE, BUGFIX) | Org **Issue Types** (`issue.type`); fallback: `type:*` label | Custom task type (`custom_item_id`) or tag | `fields.issuetype` (Direct, project-specific) | Work Item Type (or label) | Label group (`type:*`) | **⚠️ Lossy**: GitHub Issue Types are org-only; Linear has no native type field; Jira types vary per project. |
| `status` (7 canonical) | `state` + `state_reason` + **Projects v2 `Status`** single-select (or `status:*` label) | `status.status` + `status.type` (4 groups) | Workflow transition + `status.name` + `statusCategory` (3 groups) | `state` + `state.group` (5 groups) | `state` + `state.type` (6 groups) | **⚠️ Lossy** without per-project status mapping table (see §3.2). |
| `assignee` (single string) | `assignees[]` (multi-user logins) | `assignees[]` (multi-user IDs) | `fields.assignee` (`accountId` Cloud / `name` DC) | `assignees[]` (multi-UUIDs) | `assignee` (single user UUID) | **⚠️ Lossy**: Multi-assignee providers collapse to first assignee or require identity map (`login`/`email` ↔ `accountId`). |
| `labels` (`string[]`) | `labels[]` (repo-scoped) | `tags[]` (space-scoped) | `fields.labels[]` (no spaces allowed!) | `labels[]` (project UUIDs) | `labels[]` (team/workspace UUIDs) | **⚠️ Lossy**: Jira rejects spaces in labels; Plane/Linear/GitHub require name↔ID lookup or auto-creation. |
| `estimate` (T-shirt `XS..XL`) | Projects v2 Single-Select/Number field (or `size:*` label) | `points` (numeric) or `time_estimate` (ms) | Story Points custom field (`customfield_XXXXX`, numeric) | `estimate_point` (project estimate scale) | `issue.estimate` (numeric / team scale) | **⚠️ Lossy**: Ptah uses discrete T-shirt strings (`XS..XL`); ClickUp/Jira/Linear use numbers → needs configurable lookup table (`XS=1, S=2, M=3, L=5, XL=8`). |
| `parent` (single task ID) | Sub-issues `parent` (same-owner repo, ≤8 deep) | `task.parent` (same List only) | `fields.parent` (Epic or Issue) | `work_item.parent` (UUID) | `issue.parent` (UUID) | **⚠️ Lossy**: Cross-repo (different owner) on GitHub & cross-List on ClickUp fail; remote parent outside sync scope becomes unresolved ref. |
| `depends_on` (`string[]`) | Body convention / **[Unknown]** native edge | `dependencies` (`waiting_on`) | `issueLink` (`Blocks` inward) | Work-item relation (`blocked_by`) | `IssueRelation` (`blockedBy`) | **⚠️ Lossy** on GitHub (no verified universal native edge) and Jira (link type names are localized/customizable). |
| `relates_to` (`string[]`) | Body `#ref` / cross-reference | `linked_tasks` | `issueLink` (`Relates`) | Relation (`relates_to`) | `IssueRelation` (`related`) | **⚠️ Lossy** on GitHub (unstructured mentions). |
| `duplicates` (`string[]`) | `state_reason: "duplicate"` + `duplicate_issue_id` (1 target, closed only) | `linked_tasks` / tag | `issueLink` (`Duplicate`) | Relation (`duplicate`) | `IssueRelation` (`duplicate`) | **⚠️ Lossy** on GitHub (single duplicate target only on close) and ClickUp (no dedicated duplicate edge). |
| `created` / `updated` | `created_at` / `updated_at` (plus `ProjectV2Item.updatedAt`) | `date_created` / `date_updated` (epoch ms) | `fields.created` / `fields.updated` | `created_at` / `updated_at` | `createdAt` / `updatedAt` | Direct ISO/epoch conversion; mind GitHub Projects v2 `updatedAt` split. |
| `executor`, `claim`, `status_inferred`, sibling `*.md` | **Local-only** | **Local-only** | **Local-only** | **Local-only** | **Local-only** | Never synced remotely; preserved by `updateFrontmatter`. |

### 3.2 Status Mapping Matrix

Every external tracker except GitHub-Issues-only allows user-defined column/status names inside fixed semantic groups. Therefore, Ptah needs a **two-tier status mapper**: (1) **explicit per-connection config table** (`remoteStatusNameOrId <-> canonicalStatus`), with (2) **semantic group fallback** below **[Inferred]**.

| Ptah Canonical Status | GitHub Issues Only | GitHub Issues + Projects v2 | ClickUp (`status.type`) | Jira (`statusCategory`) | Plane (`state_group`) | Linear (`WorkflowState.type`) |
| --- | --- | --- | --- | --- | --- | --- |
| `backlog` | `open` (**⚠️ collides**) | `open` + Status `"Backlog"` | `open` (default start) | `new` (e.g., `"Backlog"`) | `backlog` | `backlog` (or `triage`) |
| *(remote "ready" / "todo")* → `backlog` | `open` (**⚠️ collides**) | `open` + Status `"Ready"` / `"Todo"` | `open` or `custom` (`"Ready"`) | `new` (e.g., `"Selected for Dev"` / `"To Do"`) | `unstarted` | `unstarted` (`"Todo"`) |
| `in_progress` | `open` (**⚠️ collides**) | `open` + Status `"In Progress"` | `custom` (`"In Progress"`) | `indeterminate` (`"In Progress"`) | `started` (`"In Progress"`) | `started` (`"In Progress"`) |
| `in_review` | `open` (**⚠️ collides**) | `open` + Status `"In Review"` | `custom` (`"In Review"`) | `indeterminate` (`"In Review"`) | `started` (`"In Review"`) | `started` (`"In Review"`) |
| `blocked` | `open` + `blocked` label | `open` + Status `"Blocked"` (or label) | `custom` (`"Blocked"`) | `indeterminate` (`"Blocked"`) or Flagged field | `started`/`unstarted` + `"Blocked"` state/label | `started`/`unstarted` + `"Blocked"` state/label |
| `done` | `closed` + `state_reason: "completed"` | `closed` (`completed`) + Status `"Done"` | `closed` or `done` | `done` (`"Done"` + resolution `Done`) | `completed` | `completed` |
| `cancelled` | `closed` + `state_reason: "not_planned"` (or `"duplicate"`) | `closed` (`not_planned`) + Status `"Cancelled"` | `closed` (`"Cancelled"`) | `done` (`"Won't Do"` / `"Cancelled"`) | `cancelled` | `canceled` |

> **Correction (PR #1691 review):** Ptah has no `ready` status. A remote "Ready" / "Todo" / "Selected for Dev" / `unstarted` state maps to `backlog`, optionally keeping the remote name as a label. An adapter must never write `status: ready`, because `parseTaskFile` would exclude the task as `invalid_status`.

**Lossy Collapse Risks [Inferred]**:
- **GitHub Issues without Projects v2**: Four Ptah open states (`backlog`, `in_progress`, `in_review`, `blocked`) collapse onto one `open` state unless mirrored via mutually exclusive `status:*` labels.
- **Jira**: `new` holds both backlog and "ready"/"to do" states, which all map to `backlog`; `indeterminate` conflates `in_progress`/`in_review`/`blocked`; `done` conflates `done`/`cancelled`. Also, moving `backlog -> in_review` may be **forbidden** by a Jira workflow lacking a direct transition edge (adapter must return a typed transition-blocked error or follow a multi-hop path if configured).
- **Plane & Linear**: Neither has a separate group for `in_review` or `blocked`; both rely on matching specific state names inside `started` (or labels).

---

## 4. Sync Patterns & Open-Source Prior Art

### 4.1 Open-Source Prior Art Survey

| Project & Repository | Storage Model | Sync Direction & Architecture | Conflict / ID Handling | Lesson for Ptah **[Inferred]** |
| --- | --- | --- | --- | --- |
| **`git-bug`** (`https://github.com/git-bug/git-bug`) **[Verified]** | Native Git objects (`refs/bugs/`), operation-sourced DAG (CRDT-like); does not touch working tree. | Bidirectional **Bridges** (`Importer` / `Exporter`) for GitHub, GitLab, Jira; incremental sync state stored in git config/metadata. | Reconciles concurrent edits deterministically via **Git DAG topology → Lamport clocks → cryptographic hash tie-break** (no text merge conflicts). | Separate **sync metadata/journal** from human-editable files; deterministic per-operation/per-field merge beats raw file-level diffing. |
| **`gh-issue-sync`** (`https://github.com/mitsuhiko/gh-issue-sync`) **[Verified]** | Local `.issues/open/` & `.issues/closed/` Markdown files with YAML frontmatter. | Explicit CLI `pull` / `push` / `diff` two-way mirror for GitHub Issues. | New local issues get temp IDs (`T1a2b3c`) rewritten to GitHub `#N` on push; `pull` **skips conflicting local files by default** (`--force` to overwrite) rather than silently clobbering. | Closest UX neighbor to Ptah. Never silently overwrite dirty local Markdown; surface conflicts explicitly. However, Ptah's folder names (`TASK_YYYY_NNN_xxxx`) are immutable and referenced by skills/subagents, so Ptah should **not** rename folders to `#N` on push. |
| **`bugwarrior`** (`https://github.com/GothenburgBitFactory/bugwarrior`) **[Verified]** | Local Taskwarrior database (SQLite/JSON) with User Defined Attributes (UDAs). | Primarily **one-way pull aggregator** from GitHub, Jira, GitLab, Bugzilla, etc. into a unified local task list. | Remote is authoritative for synced attributes; local annotations/tags remain local; deduplicates via external UDA keys (e.g., `githuburl`, `jiraid`). | Clean demonstration of **field ownership** (remote owns ticket fields; local owns workflow annotations) and UDA/sidecar external-key indexing. |
| **`Backlog.md`** (`https://github.com/MrLesk/Backlog.md`) **[Verified]** | Plain Markdown + YAML frontmatter in `backlog/tasks/` committed to Git; built for human + AI agent workflows. | **Git-only** (no built-in external tracker API sync). | Delegates all syncing and conflict resolution to Git branches/PRs. | Validates Markdown+frontmatter as the right agent interface, while showing that Git alone does not solve SaaS tracker interop. |
| **`git-issue`** (`https://github.com/dspinellis/git-issue`) **[Verified]** | Transparent text files inside Git repository. | Optional bidirectional import/export with GitHub & GitLab. | Relies on Git history + explicit import/export commands. | Reinforces keeping human-readable text formats stable so Git diffs remain clean. |

### 4.2 Recommended Two-Way Sync Architecture for Ptah **[Inferred]**

Because Ptah runs as a local-first Electron app where both **AI agents** (editing `task.md` on disk) and **remote teammates** (clicking Jira/GitHub/Linear UI) mutate tasks concurrently, pure Last-Writer-Wins (LWW) across whole tasks will silently drop agent or human edits. Combine four patterns:

1. **Field-Level 3-Way Merge (`base` / `local` / `remote`)**:
   - Persist a **`baseSnapshot`** of the last successfully synced canonical field values in a local sync store (e.g., `.ptah/sync-state.sqlite` or JSONL — **outside `task.md`** so agent files stay clean).
   - On sync, diff `local` vs `base` and `remote` vs `base` **per field**:
     - Only one side changed a field → apply cleanly.
     - Both sides changed the same field to the same value → converge cleanly.
     - Both sides changed the same field to different values → apply per-field policy:
       - **Scalar metadata** (`labels`, `depends_on`, `relates_to`): set-level 3-way merge (`(base ∪ addedLocal ∪ addedRemote) \ (removedLocal ∪ removedRemote)`).
       - **Workflow `status` / `title` / `assignee`**: configurable conflict policy — default to **flag conflict in UI** (or LWW with `updatedAt` + conflict audit event when auto-resolve is enabled); never silently lose a `done`/`in_review` transition.
       - **Long-form `description` / body**: treat as **field-owned** (default: remote body syncs into `task.md` description or a delimited remote section, while sibling docs `context.md` / `implementation-plan.md` are strictly **Ptah-local**).
2. **Echo Suppression (Loop Prevention)**:
   - After pushing a local change to the remote API, immediately record the resulting remote `updatedAt` and canonical field hash into `baseSnapshot` so the next `pull()` does not re-import Ptah's own write as a remote edit.
3. **Outbox / Sync Journal + Idempotency Keys**:
   - Queue local mutations in a durable local **outbox** (`idempotencyKey`, `localTaskId`, `patch`, `attempts`, `nextRetryAt`) so offline edits survive Electron restarts and respect tight rate limits (especially Plane's 60 req/min and ClickUp's 100 req/min).
   - For remote **create** operations, embed `<!-- ptah:task-id=<TASK_ID> -->` (or provider custom property) before `POST`; if the network drops after remote creation but before saving the `remoteId`, retry checks for an existing remote item with that marker before creating a duplicate.
   - For webhooks (if enabled via relay), deduplicate by delivery ID (`X-GitHub-Delivery`, ClickUp `webhook_id:history_item_id`, Linear delivery ID) and treat webhooks as **dirty-signals** triggering a scoped pull rather than blind state overwrites.
4. **Tombstones & Safe Deletion**:
   - Track `{ localTaskId, remoteId, state: 'active' | 'remote_deleted' | 'local_unlinked' }` in the sync index.
   - Linear (`trashed`/`archivedAt`) exposes explicit tombstones; GitHub, ClickUp, and Jira silently omit deleted items from incremental `since` queries, requiring periodic low-frequency ID-set reconciliation (or `404` detection on push).
   - **Safety invariant**: Never `rm -rf` a local `.ptah/specs/<TASK_ID>/` folder on remote deletion/archival — sibling research/plan artifacts may contain irreplaceable work. Mark the link `remote_deleted` and optionally transition `status` to `cancelled` (or prompt the user).

---

## 5. Recommended TypeScript Adapter Interface

Interface signatures only (58 lines; reuses canonical field concepts from `task-frontmatter.ts` without binding to any single provider):

```ts
export type CanonicalStatus =
  | 'backlog' | 'in_progress' | 'in_review' | 'blocked' | 'done' | 'cancelled'; // = TASK_STATUSES; no 'ready'

export interface TaskSourceCapabilities {
  readonly incrementalPull: boolean;
  readonly conditionalRequests: boolean; // ETag / If-None-Match
  readonly webhooks: boolean;
  readonly customStatuses: boolean;
  readonly customFields: boolean;
  readonly hierarchy: boolean;           // parent / sub-issues
  readonly relations: boolean;           // depends_on / relates_to / duplicates
  readonly softDeleteTombstones: boolean;
  readonly selfHosted: boolean;
}

export interface SyncCursor {
  readonly sinceIso?: string; readonly pageToken?: string;
  readonly etag?: string; readonly boardSweepToken?: string; // e.g. Projects v2 sweep
}

export interface CanonicalTaskFields {
  title: string; description?: string; status: CanonicalStatus; type?: string;
  assignee?: string; labels: string[]; estimate?: string; parent?: string;
  dependsOn: string[]; relatesTo: string[]; duplicates: string[];
}

export interface ExternalTaskRecord {
  readonly remoteId: string; readonly remoteKey?: string; readonly remoteUrl: string;
  readonly updatedAt: string; readonly deleted?: boolean;
  readonly remoteStatus: { readonly id: string; readonly name: string; readonly group?: string };
  readonly fields: Partial<CanonicalTaskFields>;
}

export interface PullPage {
  readonly items: readonly ExternalTaskRecord[]; readonly nextCursor: SyncCursor | null;
  readonly notModified: boolean;
  readonly rateLimit?: { readonly remaining: number; readonly resetAtIso: string };
}

export interface PushChange {
  readonly localTaskId: string; readonly remoteId?: string;
  readonly idempotencyKey: string; readonly baseUpdatedAt?: string;
  readonly patch: Partial<CanonicalTaskFields>;
}

export interface PushResult {
  readonly remoteId: string; readonly remoteKey?: string; readonly remoteUrl: string;
  readonly updatedAt: string; readonly lossyFields?: readonly string[];
}

export interface TaskSourceAdapter {
  readonly provider: 'github' | 'clickup' | 'jira' | 'plane' | 'linear';
  readonly capabilities: TaskSourceCapabilities;
  pull(cursor: SyncCursor, signal?: AbortSignal): Promise<PullPage>;
  push(change: PushChange, signal?: AbortSignal): Promise<PushResult>;
  mapStatus(dir: 'toCanonical' | 'toRemote', value: string, schema: unknown): Promise<string | null>;
  parseWebhook?(headers: Record<string, string>, rawBody: string): Promise<{ deliveryId: string; remoteIds: readonly string[] } | null>;
}
```

---

## Evidence Table

| Claim | Source URL / Citation | Date (Published / Accessed) | How Verified |
| --- | --- | --- | --- |
| Ptah frontmatter carrier schema (`status`, `title`, `type`, `labels`, `estimate`, `parent`, `depends_on`, `relates_to`, `duplicates`, `claim`, `executor`, `status_inferred`) & byte-preserving `updateFrontmatter` | `libs/backend/task-specs/src/lib/task-frontmatter.ts:34-69,415-532,557-607` | Accessed 2026-12-06 | Read via `ptah_inspect` |
| Ptah existing GitHub client uses native `fetch` (REST v2022-11-28 + GraphQL), `If-None-Match`/304 ETag handling, Zod validation, `this.secrets.get(...)`, 15 s timeout, 3x retry | `libs/backend/review-github/src/lib/github-review.adapter.ts:80,170-247,331-413` | Accessed 2026-12-06 | Read via `ptah_inspect` |
| GitHub Issues `PATCH` `state_reason` (`completed`, `not_planned`, `duplicate` + `duplicate_issue_id`, `reopened`), `since` ISO-8601 filter, milestones, org issue types (`GET /orgs/{org}/issue-types`), sub-issues REST endpoints & limits (100 direct, 8 deep, same owner) | `https://docs.github.com/en/rest/issues` (REST Issues, Sub-issues, Milestones, Issue Types) | Undated docs / Accessed 2026-12-06 | `search_web` (`docs.github.com`) |
| GitHub Projects v2 GraphQL `updateProjectV2ItemFieldValue` requires `projectId`, `itemId`, `fieldId`, `singleSelectOptionId` / `iterationId`; REST Projects endpoints exist (`docs.github.com/en/rest/projects`) | `https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-api-to-manage-projects` & `https://docs.github.com/en/rest/projects` | Undated docs / Accessed 2026-12-06 | `search_web` (`docs.github.com`) |
| Updating Projects v2 field updates `ProjectV2Item.updatedAt`, NOT underlying Issue `updated_at`; `ProjectV2.items` lacks native `updatedAt` filter (only `POSITION`) | GitHub Community / Docs (`docs.github.com` GraphQL `ProjectV2Item` & `ProjectV2.items`) | Undated / Accessed 2026-12-06 | `search_web` |
| GitHub rate limits: REST 5,000 req/hr (up to 15k GHEC), GraphQL 5,000 pts/hr (up to 10k GHEC), secondary 100 concurrent / 900 REST pts/min / 2,000 GraphQL pts/min / 80 content creates/min; authenticated `304 Not Modified` does not consume primary rate limit | `https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api` & `https://docs.github.com/en/graphql/overview/rate-limits-and-node-limits-for-the-graphql-api` | Undated docs / Accessed 2026-12-06 | `search_web` (`docs.github.com`) |
| Fine-grained PATs cannot access user-owned Projects v2 (Classic PAT `project` scope required); `projects_v2_item` webhooks are organization-only (`Projects: Read` App perm) | `https://docs.github.com/en/webhooks/webhook-events-and-payloads#projects_v2_item` & GitHub PAT docs | Undated docs / Accessed 2026-12-06 | `search_web` (`docs.github.com`) |
| `gh webhook forward` is dev-only (unsupported in production), limited to 1 active listener per repo/org (`Hook already exists`), requires `admin:org_hook` for orgs, no App webhooks; `gh auth login` default scopes (`repo`, `read:org`, `gist`) & org OAuth restrictions | `https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/receiving-webhooks-with-the-github-cli` & `https://cli.github.com/manual/gh_auth_token` | Undated docs / Accessed 2026-12-06 | `search_web` (`docs.github.com`) |
| ClickUp API v2 auth (`pk_` raw header, OAuth 2.0), status types (`open`, `custom`, `done`, `closed`), `parent` (same List), `dependencies`/`linked_tasks`, `date_updated_gt` (epoch ms), `page` (0-indexed, 100/page) + `last_page`, webhooks (`webhook_id:history_item_id`), rate limits (100 / 1,000 / 10,000 req/min by plan) | `https://developer.clickup.com/docs/` (Authentication, Tasks, Statuses, Webhooks, Rate Limits) | Undated docs / Accessed 2026-12-06 | `search_web` (`developer.clickup.com`) |
| Jira Cloud REST v3 Basic Auth & OAuth 2.0 3LO, ADF rich text, transitions API, `statusCategory` (`new`, `indeterminate`, `done`), `fields.parent`, `POST /rest/api/3/issueLink`, `/rest/api/3/search/jql` replacing deprecated `/search` (IDs-only default, `nextPageToken`, eventual consistency), dynamic webhooks (1 URL/app, 30-day expiry, `PUT /rest/api/3/webhook/refresh`), points-based rate limits, Jira DC PAT & v2 differences | `https://developer.atlassian.com/cloud/jira/platform/rest/v3/` (Search JQL, Issues, Transitions, Webhooks, Rate Limiting) | Undated docs / Accessed 2026-12-06 | `search_web` (`developer.atlassian.com`) |
| Plane API v1 (`X-API-Key` / Bearer), `/work-items/` cursor pagination, 5 fixed `state_group` values (`backlog`, `unstarted`, `started`, `completed`, `cancelled`), `?expand=`/`?fields=`, `parent`/`estimate_point`, PQL webhooks, Cloud rate limit 60 req/min vs operator-tuned self-hosted, `order_by` allowlist excluding custom properties | `https://developers.plane.so/api-reference/introduction` & Plane docs/GitHub | Undated docs / Accessed 2026-12-06 | `search_web` (`developers.plane.so`) |
| Linear GraphQL API (`https://api.linear.app/graphql`), API key (no `Bearer`) / OAuth 2.0, 6 `WorkflowState.type` values (`triage`, `backlog`, `unstarted`, `started`, `completed`, `canceled`), no generic custom fields, `IssueRelation` (`blocks`, `blockedBy`, `related`, `duplicate`), `archivedAt`/`trashed` + `includeArchived`, `updatedAt` cursor sync, `Linear-Signature` webhooks, rate limits (2,500 API key / 5,000 OAuth req/hr; 10,000 pts/query, 2M–3M pts/hr) | `https://linear.app/developers/graphql` & `https://linear.app/developers/rate-limiting` | Undated docs / Accessed 2026-12-06 | `search_web` (`linear.app`) |
| Open-source prior art: `git-bug` (Git object CRDT DAG + Lamport clocks + bridges), `gh-issue-sync` (Markdown mirror `.issues/`, temp IDs, conflict-skipping pull), `bugwarrior` (one-way pull aggregator into Taskwarrior UDAs), `Backlog.md` (Git-only Markdown+YAML AI task board), `git-issue` (file-per-issue Git tracker + GitHub/GitLab sync) | `https://github.com/git-bug/git-bug`, `https://github.com/mitsuhiko/gh-issue-sync`, `https://github.com/GothenburgBitFactory/bugwarrior`, `https://github.com/MrLesk/Backlog.md`, `https://github.com/dspinellis/git-issue` | Accessed 2026-12-06 | `search_web` (`github.com`) |

---

## Decisions

| Decision | Options Considered | Evidence | Reversible? |
| --- | --- | --- | --- |
| **Recommend adaptive polling (REST ETag + GraphQL sweep) over webhooks as Ptah's baseline GitHub sync transport** | (A) Adaptive polling; (B) Hosted GitHub App webhook relay; (C) `gh webhook forward` | Desktop Electron has no public URL; REST `304` is quota-free; `gh webhook forward` is dev-only & single-listener; `projects_v2_item` webhooks don't exist for user-owned projects. | Yes — `parseWebhook?` is included as an optional adapter hook for a future relay. |
| **Keep local sync state (`baseSnapshot`, cursors, outbox, ID map) outside `task.md`** | (A) Store sync metadata in `task.md` YAML frontmatter; (B) Separate local SQLite/JSON sync store + hidden HTML comment anchor on remote | `task.md` is read by AI skills and may be gitignored/edited directly; polluting frontmatter with opaque node IDs/ETags/base snapshots degrades skill readability and increases merge noise (`git-bug` / `bugwarrior` precedent). | Yes — can project read-only `external_url` into frontmatter later if desired. |
| **Use native `fetch` + Zod in adapter design (no heavy vendor SDK coupling in interface)** | (A) SDK-specific adapter contracts (Octokit, `@linear/sdk`, `jira.js`); (B) Provider-agnostic TypeScript contract over typed HTTP/GraphQL | `github-review.adapter.ts` already implements `fetch` + ETag + GraphQL + Zod cleanly with strict payload caps (`MAX_BYTES`, `AbortController`). | Yes — individual adapters may wrap an SDK internally behind `TaskSourceAdapter`. |

---

## Unknowns

1. **GitHub native blocking/dependency issue relationships**: Primary docs verified Sub-Issues (`parent`/`sub_issues`) and `duplicate_issue_id`, but did not confirm a GA REST/GraphQL endpoint for typed `blocked_by`/`blocks` issue edges across all plans. Verify against live GitHub REST/GraphQL schema before implementing `depends_on` sync.
2. **Jira Cloud exact per-tier numeric rate-limit point ceilings**: Confirmed that Jira Cloud uses an hourly points-based budget returning `429` + `Retry-After`, but exact per-plan numeric caps (Standard vs Premium vs Enterprise) were not verified from a primary Atlassian table. Rely dynamically on response headers and `Retry-After`.
3. **Plane API v1 `updated_at` filter query parameter**: Confirmed `updated_at` field, `order_by`, and cursor pagination on `/work-items/`, but did not verify an exact `updated_at__gt` / `since` query filter name in Plane v1 REST docs. Validate against a live Plane Cloud and self-hosted CE instance; fallback is `order_by=-updated_at` with client-side watermark cutoff.
4. **ClickUp API v3 status**: Research verified ClickUp API v2 endpoints (`api.clickup.com/api/v2/...`). Whether v3 adds cursor pagination or tombstone streams for tasks was not verified.
5. **Exact `TASK_ESTIMATES` and `TASK_TYPES` enum literals in `@ptah-extension/shared`**: Reading `libs/shared` was outside the 2-file read scope (`task-frontmatter.ts` imports them); verify exact enum values when authoring the default estimate/type mapping tables.
