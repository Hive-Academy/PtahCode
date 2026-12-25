import { AsyncLocalStorage } from 'node:async_hooks';
import type { PiLaneCall } from './cli-lane-policy-resolver';

// The SDK runner must read the same context without loading CLI detection.
export const piCalls = new AsyncLocalStorage<PiLaneCall>();
