# Context

Remote clients reach a subset of RPC methods through the desktop remote gateway. This task applies
one shared file access policy to remote callers of the remote-reachable methods that return file
content, patch text or file names.

## Scope

- One guard module in `libs/backend/rpc-handlers/src/lib/remote-access/` decides per call whether
  the caller is remote and checks paths against the single name list in `file-link-root-policy.ts`.
- File viewer, Git content, output style, task document, task hygiene and quality methods apply
  the policy to remote callers. Responses are filtered as new copies; service results and caches
  are not changed.
- A classification table in `libs/backend/remote-access` records the content class of every
  remote-reachable method; the registry spec checks that the guarded method list matches it.
- Desktop callers keep their current behaviour.

## Verification

Focused Jest suites, lint and typecheck for the changed projects; gateway specs drive the real
remote gateway with the real handlers.
