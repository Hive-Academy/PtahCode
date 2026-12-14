# PR 1769 open review threads (head 0abc3b2dd0)

## thread PRRT_kwDOPngTds7Dlvp7
- path: libs/backend/usage-analytics/src/lib/usage-summary.service.ts:134

### 🟠 Major · Ledger totals and fallback deduplication observe different writes

**Impact:** The workspace usage summary can overcount or undercount Codex tokens and spend during concurrent ledger writes\.

The replay row limit is read before ledger aggregation and applies only to replay matching\. A replay inserted between those reads enters the totals but cannot suppress its fallback event\. A lane or checkpoint inserted after aggregation can suppress fallback despite contributing nothing to the totals\.

**Evidence**

- [libs/backend/usage\-analytics/src/lib/usage\-summary\.service\.ts:134](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/usage-analytics/src/lib/usage-summary.service.ts#L134) — const replayHighWater = \{ value: undefined as number \| undefined \};

- [libs/backend/usage\-analytics/src/lib/usage\-summary\.service\.ts:271](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/usage-analytics/src/lib/usage-summary.service.ts#L271) — const ledgerGroups = await this\.statsRepository\.getWorkspaceUsageGroups\(

- [libs/backend/usage\-analytics/src/lib/usage\-summary\.service\.ts:417](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/usage-analytics/src/lib/usage-summary.service.ts#L417) — if \(await this\.ledgerHoldsTurn\(plannedSource, contribution, workspaceKey, since, until, turnChecks, replays, replayHighWater\.value, laneWindows\)\) continue;

- [libs/backend/usage\-analytics/src/lib/usage\-summary\.service\.ts:562](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/usage-analytics/src/lib/usage-summary.service.ts#L562) — const live = cached ?? await repository\.hasWorkspaceCodexRun\(workspaceKey, sessionId, accountRef, since, until, false\);

- [libs/backend/usage\-analytics/src/lib/usage\-summary\.service\.ts:565](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/usage-analytics/src/lib/usage-summary.service.ts#L565) — const windows = laneWindows\.get\(key\) ?? await repository\.codexLaneWindows\(workspaceKey, sessionId, accountRef, since, until\);

- [libs/backend/usage\-analytics/src/lib/usage\-summary\.service\.ts:569](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/usage-analytics/src/lib/usage-summary.service.ts#L569) — const counts = replays\.get\(key\) ?? await repository\.codexReplayCounts\(workspaceKey, sessionId, accountRef, since, until, replayHighWater\);

- [libs/backend/persistence\-sqlite/src/lib/session\-store/provider\-turn\-queries\.ts:219](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/persistence-sqlite/src/lib/session-store/provider-turn-queries.ts#L219) — AND t\.rowid &lt;= ?

- [libs/backend/persistence\-sqlite/src/lib/session\-store/provider\-turn\-queries\.ts:248](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/persistence-sqlite/src/lib/session-store/provider-turn-queries.ts#L248) — AND t\.occurred\_at\_ms &gt;= ? AND t\.occurred\_at\_ms &lt; ?\`\)

<details><summary>Prompt for AI agents</summary>

Compute ledger totals and Codex replay, checkpoint and lane ownership from the same SQLite snapshot, or derive matching evidence from the exact rows included in the summary\. Test commits both before and after aggregation\.

</details>

<!-- ptah-review:finding:01M9S3P892KCJTM7F4F4HK23VR -->

---

## thread PRRT_kwDOPngTds7Dlvp_
- path: apps/ptah-electron/src/di/phase-2-libraries.ts:334

### 🟠 Major · Keep Codex sessions roots inside their registered homes

**Impact:** The usage import can persist another home’s token counts, thread identifiers, and workspace attribution under the selected account reference\. The live analytics reader can also use that home’s usage and model data\.

Electron labels the lexical sessions path with the parent home’s account reference\. Both readers then accept the resolved target of the sessions path as the containment boundary, so a link at that path bypasses the boundary\.

**Evidence**

- [apps/ptah\-electron/src/di/phase\-2\-libraries\.ts:334](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/apps/ptah-electron/src/di/phase-2-libraries.ts#L334) — roots\.push\(\{ root: path\.join\(canonicalPath, 'sessions'\), routeFingerprint, accountRef \}\);

- [libs/backend/usage\-analytics/src/lib/sources/codex\.source\.ts:57](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/usage-analytics/src/lib/sources/codex.source.ts#L57) — const canonical = await fs\.realpath\(normalized\.root\)\.catch\(\(\) =&gt; path\.normalize\(normalized\.root\)\);

- [libs/backend/usage\-analytics/src/lib/sources/codex\.source\.ts:187](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/usage-analytics/src/lib/sources/codex.source.ts#L187) — if \(workspaceMatches\(fact\.workspaceRoot, workspacePath\)\) facts\.push\(\{ \.\.\.fact, accountRef \}\);

- [libs/backend/usage\-analytics/src/lib/usage\-reconciliation\.service\.ts:538](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts#L538) — canonical = await this\.sources\.realpath\(entry\.root\);

- [libs/backend/usage\-analytics/src/lib/usage\-reconciliation\.service\.ts:563](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts#L563) — const withinRoot = relative\(canonicalRoot, canonical\);

- [libs/backend/usage\-analytics/src/lib/usage\-reconciliation\.service\.ts:342](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts#L342) — const result = await this\.scanFile\(this\.collectors\[source\], canonical, PASS\_BYTE\_BUDGET, entry?\.accountRef\);

<details><summary>Prompt for AI agents</summary>

Preserve the canonical home boundary in structured root descriptors\. Require the resolved sessions directory to remain beneath that home before enumeration in both readers\. Apply the existing rollout containment check inside the validated sessions directory\. Cover a sessions link that targets an unlisted second home and preserve support for resolving the ambient home override itself\.

</details>

<!-- ptah-review:finding:01M9S3P89A6XPTEW04GRNFS9XE -->

---

## thread PRRT_kwDOPngTds7DlvqB
- path: libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts:538

### 🟠 Major · Revalidate a Codex home’s identity before importing from a cached worker root

**Impact:** Replacing a registered home directory can cause the worker to persist the replacement’s usage under the former account reference even though fresh registry resolution rejects the replacement\.

The registry verifies a named home’s physical identity when it builds the root descriptor\. The Electron worker reuses that descriptor across scans and the scanner accepts the directory now at that path without comparing its physical identity to the advertised fingerprint\.

**Evidence**

- [libs/backend/auth\-providers/src/lib/providers/codex/codex\-home\-registry\.ts:189](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts#L189) — route\.fingerprint \!== profile\.route\_fingerprint \|\|

- [apps/ptah\-electron/src/di/phase\-2\-libraries\.ts:334](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/apps/ptah-electron/src/di/phase-2-libraries.ts#L334) — roots\.push\(\{ root: path\.join\(canonicalPath, 'sessions'\), routeFingerprint, accountRef \}\);

- [apps/ptah\-electron/src/usage\-import/usage\-import\-worker\-composition\.ts:73](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/apps/ptah-electron/src/usage-import/usage-import-worker-composition.ts#L73) — listCodexRoots: async \(\) =&gt; roots\.current\(\)\.codexRoots,

- [libs/backend/usage\-analytics/src/lib/import\-worker/usage\-import\-worker\-client\.ts:144](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-client.ts#L144) — this\.post\(child, \{ type: 'refresh' \}\);

- [libs/backend/usage\-analytics/src/lib/import\-worker/usage\-import\-worker\-client\.ts:147](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-client.ts#L147) — void this\.checkRoots\(child\);

- [libs/backend/usage\-analytics/src/lib/usage\-reconciliation\.service\.ts:548](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts#L548) — roots\.set\(canonical, \{ \.\.\.entry, canonicalRoot: canonical \}\);

- [libs/backend/usage\-analytics/src/lib/usage\-reconciliation\.service\.ts:342](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts#L342) — const result = await this\.scanFile\(this\.collectors\[source\], canonical, PASS\_BYTE\_BUDGET, entry?\.accountRef\);

<details><summary>Prompt for AI agents</summary>

Verify each structured root’s home fingerprint against current filesystem identity at scan time, including when resuming a pending file\. Skip stale descriptors before reading or persisting usage\. Test a replacement real directory at the same path while the worker still holds the old descriptor\.

</details>

<!-- ptah-review:finding:01M9S3P89D0SRQ2ABTMAYJCA0P -->

---

## thread PRRT_kwDOPngTds7DlvqE
- path: libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts:485

### 🟠 Major · Wire account\-scoped Codex usage into the CLI lane host

**Impact:** CLI lane spend and token totals can be counted twice after Electron imports the same rollout, with the two copies attributed to different account scopes\.

The CLI profile resolver omits usageRefForHome\. Its completed lane turns therefore enter the shared ledger in the legacy ambient scope, while Electron imports the same home under its own scoped reference\. Replay suppression requires the two account references to match\.

**Evidence**

- [libs/backend/cli\-engine/src/lib/codex\-lane\-runtime\-composition\.ts:191](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts#L191) — const profiles: CodexLaneProfileResolver = \{

- [libs/backend/cli\-engine/src/lib/container\.ts:533](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/cli-engine/src/lib/container.ts#L533) — // One session store for every project, shared with the desktop app and

- [libs/backend/cli\-agent\-runtime/src/lib/cli\-agents/cli\-adapters/codex/codex\-app\-server\-lane\.adapter\.ts:485](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts#L485) — const codexUsageRef = await this\.profiles\.usageRefForHome?\.\(normalizedHome\);

- [libs/backend/cli\-agent\-runtime/src/lib/cli\-agents/agent\-process\-manager\.service\.ts:4883](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts#L4883) — usageRef === undefined ? info : \{ \.\.\.info, codexAccount: \{ route: \{ usageRef \} \} \},

- [libs/backend/cli\-agent\-runtime/src/lib/cli\-agents/lane\-completion\-outcome\.ts:255](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts#L255) — \.\.\.\(typeof usageRef === 'string' &amp;&amp; usageRef\.trim\(\) &amp;&amp; usageRef\.length &lt;= 128

- [libs/backend/auth\-providers/src/lib/providers/codex/codex\-usage\-ref\.resolver\.ts:48](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/auth-providers/src/lib/providers/codex/codex-usage-ref.resolver.ts#L48) — const usageRef = legacyOwner

- [libs/backend/persistence\-sqlite/src/lib/session\-store/usage\-analytics\-sql\.ts:129](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/persistence-sqlite/src/lib/session-store/usage-analytics-sql.ts#L129) — OR \(live\.producer = 'cli\-lane' AND $\{liveProvider\} = 'openai\-codex' AND $\{sameAccount\}\)

<details><summary>Prompt for AI agents</summary>

Resolve the CLI lane’s physical home through the shared Codex usage\-scope policy before launch\. Use the same account reference as Electron import for the same physical home and cover the two\-host write\-and\-replay flow with two homes\.

</details>

<!-- ptah-review:finding:01M9S3P89FRVY6HWNA7JR0D1FW -->

---

## thread PRRT_kwDOPngTds7DlvqG
- path: apps/ptah-electron/src/di/codex-lane-composition.ts:171

### 🟠 Major · Use the Electron lane’s selected home for usage admission

**Impact:** A signed\-in default Codex lane can pass the account probe and still fail to launch\.

Electron lane composition and the usage registry apply different ambient\-home fallback rules\. The new mandatory usage lookup throws when the selected lane home is outside the registry’s discovered roots\.

**Evidence**

- [apps/ptah\-electron/src/di/codex\-lane\-composition\.ts:136](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/apps/ptah-electron/src/di/codex-lane-composition.ts#L136) — input\.env\['HOME'\] \|\| input\.env\['USERPROFILE'\] \|\| homedir\(\),

- [apps/ptah\-electron/src/di/codex\-lane\-composition\.ts:159](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/apps/ptah-electron/src/di/codex-lane-composition.ts#L159) — binaryPath ?? current\.selected\.path, accountHome, current,

- [apps/ptah\-electron/src/di/codex\-lane\-composition\.ts:171](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/apps/ptah-electron/src/di/codex-lane-composition.ts#L171) — usageRefForHome: \(home\) =&gt; resolveElectronCodexUsageRef\(container, logger, home\),

- [libs/backend/auth\-providers/src/lib/providers/codex/codex\-home\-resolver\.ts:24](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/auth-providers/src/lib/providers/codex/codex-home-resolver.ts#L24) — const home = homeDirectory ?? homedir;

- [libs/backend/auth\-providers/src/lib/providers/codex/codex\-home\-registry\.ts:219](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts#L219) — const path = this\.ambientResolver\.path;

- [apps/ptah\-electron/src/di/codex\-runtime\-composition\.ts:850](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/apps/ptah-electron/src/di/codex-runtime-composition.ts#L850) — if \(\!root\) throw new Error\('Codex home is not a known usage root'\);

- [libs/backend/cli\-agent\-runtime/src/lib/cli\-agents/cli\-adapters/codex/codex\-app\-server\-lane\.adapter\.ts:485](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts#L485) — const codexUsageRef = await this\.profiles\.usageRefForHome?\.\(normalizedHome\);

<details><summary>Prompt for AI agents</summary>

Use one ambient\-home selection policy for the registry and Electron native lane composition, or resolve the lane’s admitted physical home directly through the shared usage\-scope policy\. Cover a signed\-in lane with different USERPROFILE and OS home values\.

</details>

<!-- ptah-review:finding:01M9S3P89HKC1JVMS4DM0VCCZ1 -->

---

## thread PRRT_kwDOPngTds7DlvqH
- path: apps/ptah-electron/src/di/codex-usage-roots.ts:18

### 🟡 Minor · Codex usage reports complete when home discovery omits named accounts

**Impact:** The workspace usage summary can label incomplete Codex history as complete during a named\-home metadata failure\.

When the named\-profile read throws, the registry returns the ambient root and calls a throttled warning callback\. Electron logs the warning but does not signal the omission to the Codex source’s per\-read onSkipped callback\.

**Evidence**

- [libs/backend/auth\-providers/src/lib/providers/codex/codex\-home\-registry\.ts:105](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts#L105) — if \(\!onDegraded \|\| this\.warnedUsageDegradation\) return;

- [libs/backend/auth\-providers/src/lib/providers/codex/codex\-home\-registry\.ts:122](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts#L122) — profiles = this\.registeredNamedProfiles\(SELECTED\_ACCOUNT\_LABEL\);

- [libs/backend/auth\-providers/src/lib/providers/codex/codex\-home\-registry\.ts:125](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts#L125) — return roots;

- [apps/ptah\-electron/src/di/codex\-usage\-roots\.ts:18](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/apps/ptah-electron/src/di/codex-usage-roots.ts#L18) — const roots = registry\.distinctUsageRoots\(\(\) =&gt;

- [apps/ptah\-electron/src/di/phase\-2\-libraries\.ts:328](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/apps/ptah-electron/src/di/phase-2-libraries.ts#L328) — listCodexRoots: async \(onSkipped\) =&gt; \{

- [apps/ptah\-electron/src/di/phase\-2\-libraries\.ts:331](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/apps/ptah-electron/src/di/phase-2-libraries.ts#L331) — for \(const \{ canonicalPath, routeFingerprint, resolveRef \} of codexUsageRoots\(c, logger\)\) \{

- [libs/backend/usage\-analytics/src/lib/sources/codex\.source\.ts:52](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/usage-analytics/src/lib/sources/codex.source.ts#L52) — const entries = typeof this\.homes === 'string' ? \[path\.join\(this\.homes, 'sessions'\)\] : await this\.homes\.listCodexRoots\(onSkipped\);

- [libs/backend/usage\-analytics/src/lib/sources/codex\.source\.ts:137](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/usage-analytics/src/lib/sources/codex.source.ts#L137) — for \(const home of await this\.roots\(\(\) =&gt; \{ partial = true; \}\)\) \{

- [libs/backend/usage\-analytics/src/lib/sources/codex\.source\.ts:155](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/usage-analytics/src/lib/sources/codex.source.ts#L155) — return \{ contributions: facts, status: \{ sourceId: 'codex', status: partial \|\| malformed ? 'partial' : 'complete', scannedFiles, malformedRecords: malformed, \.\.\.\(partial ? \{ reason: signal?\.aborted ? 'time\-budget' : 'Some files or workspace metadata were unavailable' \} : \{\}\) \} \};

<details><summary>Prompt for AI agents</summary>

Propagate incomplete home discovery to the per\-read onSkipped callback even when the warning was already logged\. Keep reading healthy homes and test repeated degraded reads\.

</details>

<!-- ptah-review:finding:01M9S3P897PR7NT2MFG61CSWFF -->

---

## thread PRRT_kwDOPngTds7DlvqK
- path: apps/ptah-electron/src/activation/usage-import-start.ts:93

### 🟡 Minor · Report incomplete usage import when Electron omits roots

**Impact:** The durable import status claims coverage for a pass that never scanned some account histories\.

Electron truncates the root lists and drops roots whose account lookup fails\. The worker payload carries only the remaining roots, so reconciliation can mark a partial scan caught up and advance the provider watermark\.

**Evidence**

- [apps/ptah\-electron/src/activation/usage\-import\-start\.ts:85](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/apps/ptah-electron/src/activation/usage-import-start.ts#L85) — const codexRoots = \[\.\.\.\(await sources\.listCodexRoots\(\)\)\];

- [apps/ptah\-electron/src/activation/usage\-import\-start\.ts:93](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/apps/ptah-electron/src/activation/usage-import-start.ts#L93) — roots\.length = MAX\_IMPORT\_ROOTS;

- [apps/ptah\-electron/src/di/phase\-2\-libraries\.ts:336](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/apps/ptah-electron/src/di/phase-2-libraries.ts#L336) — onSkipped?\.\(\);

- [libs/backend/usage\-analytics/src/lib/import\-worker/usage\-import\-worker\-protocol\.ts:12](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-protocol.ts#L12) — export const MAX\_IMPORT\_ROOTS = 64;

- [libs/backend/usage\-analytics/src/lib/import\-worker/usage\-import\-worker\-protocol\.ts:32](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-protocol.ts#L32) — export const usageImportRootsSchema = z\.object\(\{

- [libs/backend/usage\-analytics/src/lib/usage\-reconciliation\.service\.ts:736](https://github.com/Hive-Academy/PtahCode/blob/0abc3b2dd065e06c6789b6ae417dd99600e556c1/libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts#L736) — const patch: UsageImportStatusPatch = \{ state: 'caught\-up', caughtUpAtMs: now, lastError: null, \.\.\.watermark, \.\.\.recordCounts \};

<details><summary>Prompt for AI agents</summary>

Propagate per\-provider root discovery and truncation status through worker initialization and refresh\. Keep partial passes from advancing the complete\-coverage watermark\. Schedule excess roots in bounded batches if all eligible roots should be imported\.

</details>

<!-- ptah-review:finding:01M9S3P89M3AT5S9JY9ZHFKGDN -->

---

