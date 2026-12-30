# Context

Make the slowest specs faster without removing a test or an assertion.

- The pi-worker spec: split into three files with shared test support. The
  "stops a running command" cases wait for the exit of the process that would
  write `late.txt`, not for a fixed time.
- The owner lifecycle spec: an injected exit grace delay
  (`LANE_EXIT_GRACE_MS`). The production default stays 3000 ms and one test
  proves it.
- The two worker-runtime specs that import the rpc-handlers barrel: merged, so
  one file loads it. The code under test imports the barrel itself.
- The live-voice turn-end timing spec: not changed. It already uses fake timers
  and a feature branch edits it.
