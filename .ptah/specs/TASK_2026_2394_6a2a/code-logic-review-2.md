# Code Logic Review 2 (in progress)
B1: first review wrong (pattern /turn|recap|.../ does not match chat:permission-close).
- guard reviewed: backstop ok (hourly 10 + consecutive 3 + success reset); still checking pump/dispatcher/callers
- pump/dispatcher read: no human-after-correction path found; checking executor/handler

# Verdict: APPROVE (minors only)
- B1: first review wrong; pattern /turn|recap|ptah-?ui|change-?set|host-?source|turn-?tests|usage/i does not match chat:permission-close; only that one name added.
- M1 backstop: 3 consecutive / 10 hourly, no off-by-one; one report per trip. Minor: hostRecoveries map never evicted per session.
- M3: continuation vetoed by humanInputCount/humanStop/userDeny; merged only into host-origin prompts; consumed flag prevents double delivery. Native-already-sent case: separate later turn, harmless.
- M4/M2/minors: fixed. Minor: dropped malformed human answer leaves prompt pending.
