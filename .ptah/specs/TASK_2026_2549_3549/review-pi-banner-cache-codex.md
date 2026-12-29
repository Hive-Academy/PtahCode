# Codex review: Pi sign-in banner and auth status cache

## Finding (low)

`libs/backend/rpc-handlers/src/lib/host-profile/pi-settings-rpc-handlers.ts:40`

When a desktop caller sends null or omits the parameters for `provider:piSettings`, the Pi settings parser rejects the
request. The new `finally` block then reads `action.action` and throws a TypeError, masking the validation error. Guard
both comparisons with optional chaining to preserve the original error.

## Coordinator response

Confirmed and fixed with the suggested guard. A test sends a null request and expects the original error.
