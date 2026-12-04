# PtahCode review on 60230b15f0 (PR #1533)

## libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.ts:1191

Thread: PRRT_kwDOPngTds69ILKn

### 🟠 Major · Starting analysis in a second workspace leaves a phantom running record

**Impact:** Setup lists the second workspace’s analysis as running and the live\-record guard prevents starting another analysis there during the session\.

The page checks whether the runner is active for the current workspace, but the runner joins any in\-flight promise\. A new record in the second workspace never owns work and the coordinator only settles records it saw running for the runner’s workspace\.

**Evidence**

- [libs/frontend/onboarding/src/lib/analyze/analyze\-workspace\.page\.ts:680](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.ts#L680) — return this\.runner\.isRunningForWorkspace\(this\.workspacePath\(\)\);

- [libs/frontend/onboarding/src/lib/analyze/analyze\-workspace\.page\.ts:1181](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.ts#L1181) — if \(\!this\.setupReady\(\) \|\| this\.hasLiveRun\(\)\) return;

- [libs/frontend/onboarding/src/lib/analyze/analyze\-workspace\.page\.ts:1191](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.ts#L1191) — ? this\.setupRuns\.start\('analysis', workspace\)

- [libs/frontend/onboarding/src/lib/analyze/analyze\-workspace\.page\.ts:1213](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.ts#L1213) — this\.runner\.startFreshAnalysis\(workspace\),

- [libs/frontend/onboarding/src/lib/analyze/analyze\-workspace\.page\.ts:1418](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.ts#L1418) — return this\.isAnalysisActive\(\) \|\| this\.findLiveAnalysisRecord\(\) \!== null;

- [libs/frontend/setup\-wizard/src/lib/services/wizard\-analysis\-runner\.service\.ts:195](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/setup-wizard/src/lib/services/wizard-analysis-runner.service.ts#L195) — const normalized = normalizeSetupWorkspacePath\(workspacePath\);

- [libs/frontend/setup\-wizard/src/lib/services/wizard\-analysis\-runner\.service\.ts:626](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/setup-wizard/src/lib/services/wizard-analysis-runner.service.ts#L626) — return this\.inFlight;

- [libs/frontend/setup\-wizard/src/lib/services/setup\-run\.store\.ts:345](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/setup-wizard/src/lib/services/setup-run.store.ts#L345) — this\.liveThisSession\.add\(record\.id\);

- [libs/frontend/setup\-wizard/src/lib/services/setup\-run/setup\-run\-analysis\.coordinator\.ts:79](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-analysis.coordinator.ts#L79) — if \(this\.host\.isLiveThisSession\(record\.id\)\) return;

- [libs/frontend/setup\-wizard/src/lib/services/setup\-run/setup\-run\-analysis\.coordinator\.ts:161](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-analysis.coordinator.ts#L161) — for \(const record of this\.host\.runsFor\(workspace\)\) \{

<details><summary>Prompt for AI agents</summary>

Return an explicit launch outcome keyed by workspace\. Join only the matching workspace’s run and surface a busy outcome for another workspace while the runner is occupied\. Publish a running record only after the runner accepts or joins work for that workspace, including the retry and rerun entry points\. Cover a workspace switch while the first launch promise is pending\.

</details>

<!-- ptah-review:finding:01M8J0Q0PTF203H260NX0P3KPV -->

## libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-skill-review.coordinator.ts:43

Thread: PRRT_kwDOPngTds69ILKp

### 🟠 Major · A workspace switch can settle a skill review against the wrong folder

**Impact:** The original workspace has a newly settled review record with no saved review and no judged recommendations for its analysis\.

The coordinator awaits a stored\-review lookup and then issues a second RPC with only the analysis run ID\. The recommendation handler resolves the active workspace at request time and treats a missing analysis as a successful empty result\. The coordinator promotes the original workspace’s run to needs\-input on that reply\.

**Evidence**

- [libs/frontend/onboarding/src/lib/analyze/analyze\-skills\.page\.ts:915](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.ts#L915) — review = await this\.setupRuns\.reviewSkills\(record\.id, \{ force: rerun \}\);

- [libs/frontend/setup\-wizard/src/lib/services/setup\-run/setup\-run\-skill\-review\.coordinator\.ts:30](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-skill-review.coordinator.ts#L30) — const stored = await this\.readStoredReview\(analysisRunId\);

- [libs/frontend/setup\-wizard/src/lib/services/setup\-run/setup\-run\-skill\-review\.coordinator\.ts:43](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-skill-review.coordinator.ts#L43) — const review = this\.rpc\.recommendAnalysisSkills\(analysisRunId\);

- [libs/frontend/setup\-wizard/src/lib/services/setup\-run/setup\-run\-skill\-review\.coordinator\.ts:47](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-skill-review.coordinator.ts#L47) — this\.applyReviewed\(id\);

- [libs/frontend/setup\-wizard/src/lib/services/setup\-run/setup\-run\-skill\-review\.coordinator\.ts:99](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-skill-review.coordinator.ts#L99) — status: 'needs\-input',

- [libs/frontend/setup\-wizard/src/lib/services/wizard\-rpc\.service\.ts:619](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/setup-wizard/src/lib/services/wizard-rpc.service.ts#L619) — \{ runId \},

- [libs/frontend/setup\-wizard/src/lib/services/wizard\-rpc\.service\.ts:643](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/setup-wizard/src/lib/services/wizard-rpc.service.ts#L643) — \{ runId \},

- [libs/backend/rpc\-handlers/src/lib/handlers/setup\-rpc\.handlers\.ts:1055](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts#L1055) — const workspaceRoot = this\.workspaceProvider\.getWorkspaceRoot\(\);

- [libs/backend/rpc\-handlers/src/lib/handlers/setup\-rpc\.handlers\.ts:1075](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts#L1075) — return storage\.loadByRunId\(workspaceRoot, runId\);

- [libs/backend/rpc\-handlers/src/lib/handlers/setup\-rpc\.handlers\.ts:1085](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts#L1085) — return empty\('The saved analysis run was not found in this workspace\.'\);

- [libs/backend/rpc\-handlers/src/lib/handlers/setup\-rpc\.handlers\.ts:1117](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts#L1117) — await this\.persistSkillReview\(workspaceRoot, runId, review\);

<details><summary>Prompt for AI agents</summary>

Pass the run record’s workspace through both skill\-review RPCs and resolve it through the exact open\-workspace authorization used by analysis reads\. Return a recoverable failure for an absent analysis rather than marking the record ready\. Exercise a workspace switch between the stored\-review lookup and the judged request\.

</details>

<!-- ptah-review:finding:01M8J0Q0PZYWR2X9PRT1HGJ8CZ -->

## libs/frontend/chat-state/src/lib/tab-persistence.ts:433

Thread: PRRT_kwDOPngTds69ILKt

### 🟠 Major · Legacy global tab restore leaves the removed Setup tab selected

**Impact:** On a host using the global tab envelope, an untargeted first chat send can use the removed ID and start a session with no corresponding local conversation tab\.

Global tab restore filters out both legacy Setup workflows but copies the saved activeTabId unchanged\. A removed tab ID therefore survives in the active signal and prevents the normal create\-on\-send path from allocating a chat tab\.

**Evidence**

- [libs/frontend/chat\-state/src/lib/tab\-persistence\.ts:217](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/chat-state/src/lib/tab-persistence.ts#L217) — if \(\!isLegacySetupWorkflow\(tab\.workflow\)\) \{

- [libs/frontend/chat\-state/src/lib/tab\-persistence\.ts:433](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/chat-state/src/lib/tab-persistence.ts#L433) — return dropLegacySetupTabs\(tabs, workspacePath\)\.map\(sanitizeRestoredTab\);

- [libs/frontend/chat\-state/src/lib/tab\-manager\.service\.ts:3369](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/chat-state/src/lib/tab-manager.service.ts#L3369) — this\.\_tabs\.set\(sanitizeRestoredTabs\(state\.tabs as TabState\[\]\)\);

- [libs/frontend/chat\-state/src/lib/tab\-manager\.service\.ts:3370](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/chat-state/src/lib/tab-manager.service.ts#L3370) — this\.\_activeTabId\.set\(state\.activeTabId ?? null\);

- [libs/frontend/chat/src/lib/services/message\-sender\.service\.ts:706](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/chat/src/lib/services/message-sender.service.ts#L706) — let activeTabId = options?\.tabId ?? this\.tabManager\.activeTabId\(\);

- [libs/frontend/chat/src/lib/services/message\-sender\.service\.ts:727](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/chat/src/lib/services/message-sender.service.ts#L727) — if \(\!activeTabId\) \{

- [libs/frontend/chat/src/lib/services/message\-sender\.service\.ts:771](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/chat/src/lib/services/message-sender.service.ts#L771) — this\.tabManager\.appendUserMessageAndResetStreaming\(activeTabId, \[

- [libs/frontend/chat/src/lib/services/message\-sender\.service\.ts:784](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/chat/src/lib/services/message-sender.service.ts#L784) — tabId: activeTabId, // Frontend correlation ID

<details><summary>Prompt for AI agents</summary>

Validate the saved active ID against the sanitized global tab array, as the workspace restore does\. Add a restore regression for a global envelope whose active ID points to a dropped Setup tab and verify that the next untargeted send can create a chat tab\.

</details>

<!-- ptah-review:finding:01M8J0Q0Q18CM7018592XHP4Y4 -->

## libs/frontend/setup-wizard/src/lib/services/setup-run.store.ts:657

Thread: PRRT_kwDOPngTds69ILKv

### 🟡 Minor · Dismissed migrated Setup runs can return after restart

**Impact:** A terminal migrated run returns to Setup after reload if the user dismissed it before any chat\-tab write cleaned the original envelope\.

Workspace restore removes legacy Setup tabs only from the loaded array and queues them in memory\. The source envelope is left on disk until a chat save occurs\. Dismissing the adopted record removes it from the Setup index, and legacy adoption bypasses the dismissal checks\.

**Evidence**

- [libs/frontend/chat\-state/src/lib/tab\-workspace\-partition\.service\.ts:639](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/chat-state/src/lib/tab-workspace-partition.service.ts#L639) — const stored = localStorage\.getItem\(key\);

- [libs/frontend/chat\-state/src/lib/tab\-workspace\-partition\.service\.ts:648](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/chat-state/src/lib/tab-workspace-partition.service.ts#L648) — const tabs = sanitizeRestoredTabs\(state\.tabs as TabState\[\], workspacePath\);

- [libs/frontend/chat\-state/src/lib/tab\-manager\.service\.ts:863](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/chat-state/src/lib/tab-manager.service.ts#L863) — this\.\_tabs\.set\(result\.tabs\);

- [libs/frontend/chat\-state/src/lib/tab\-manager\.service\.ts:3258](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/chat-state/src/lib/tab-manager.service.ts#L3258) — if \(\!pending\) return;

- [libs/frontend/setup\-wizard/src/lib/services/setup\-run\.store\.ts:377](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/setup-wizard/src/lib/services/setup-run.store.ts#L377) — const record = createBoundRunRecord\(binding, lastActivityAt\);

- [libs/frontend/setup\-wizard/src/lib/services/setup\-run\.store\.ts:493](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/setup-wizard/src/lib/services/setup-run.store.ts#L493) — this\.remove\(id\);

- [libs/frontend/setup\-wizard/src/lib/services/setup\-run\.store\.ts:657](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/setup-wizard/src/lib/services/setup-run.store.ts#L657) — for \(const tab of consumeLegacySetupTabs\(\)\)

- [libs/frontend/setup\-wizard/src/lib/services/setup\-run/setup\-run\-bound\.coordinator\.ts:401](https://github.com/Hive-Academy/PtahCode/blob/60230b15f077f45f129ba86944c71125e0234802/libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-bound.coordinator.ts#L401) — : 'interrupted';

<details><summary>Prompt for AI agents</summary>

Make the legacy handoff durable and idempotent\. Retire the source tab only after the destination or a migration marker is persisted, or consult a durable dismissal keyed by workspace, workflow, and legacy tab ID before re\-adoption\. Cover dismissing a migrated run and reloading when no chat save occurred\.

</details>

<!-- ptah-review:finding:01M8J0Q0Q4XRWP56CGHCNVAP2H -->

