# Abort the replaced canvas running-limit read

## Problem
`CanvasRunningCapService` reads the running limit with an RPC call. A replaced read,
a read that reaches its deadline and a destroyed service left the RPC call and its
timer pending.

## Change
Each read owns an `AbortController` and passes its signal to the RPC call. The RPC
timeout becomes a backstop after the read deadline. Spec:
`canvas-running-cap.service.rpc.spec.ts` (fails without the product change).

## Verification
Focused Jest run of the two service specs, `tsc` of the lib, ESLint of the changed
files, `npm run preflight`.
