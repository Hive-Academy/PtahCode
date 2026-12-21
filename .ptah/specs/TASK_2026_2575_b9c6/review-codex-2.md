APPROVED

1. **Fixed.** Capped grep with a null exit reaches truncation. Timeout and unavailability still throw, and uncapped grep still requires exit 0 or 1.
2. **Fixed.** Every stop path sets one reason before stopping. Later cap, timeout or abort events preserve it. The new test passes. The timer is armed before the spawn wait resumes and remains armed through the cap. Advancing 100 ms before close would previously have set timedOut too, failing the assertion.
3. **Fixed.** Checks and dependencies report unavailable with “Output limit reached” even for exit 0 or null. Checks mark truncation. Dependency results have no truncation field. Ordinary unavailable, success and failure paths remain intact. No third missed consumer found in context/.
4. **Fixed.** Both fixtures use null exits. Without the line drop, src/trailing.ts:999 parses as a fourth caller and dependent path, failing both exact assertions. The 60-row case separately verifies the 50-caller limit.
5. **Fixed.** The ls-files assertion requires all 1,000,001 x characters and a false cap flag. A capped prefix now fails.

Electron Jest passed 15/15. Review-core Jest passed 101/101 across four suites with a config module warning. Requested tsc exited 0. Its solution config has no input files, so it did not type-check referenced projects.

Pre-fix failures and capped exit-zero consumer behavior were traced in code. No old-code rerun or live OS race test. Previously approved areas excluded.
