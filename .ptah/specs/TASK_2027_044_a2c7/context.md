# A chat in a worktree uses the provider of its workspace

## Problem

On 2027-01-02 the start of a child chat (`ptah_session_start`) failed twice with "Codex chat
requires a host with the native Codex runtime", although the workspace was set to Claude. On
2027-01-01 at 21:20 UTC the same error refused a message to an existing Claude chat that runs in
a worktree.

## Cause

The launch resolves the provider two times:

1. The admission reads it for the workspace of the chat (`ChatRuntimeProfileService.prepare`).
   Result: Claude.
2. `SdkQueryOptionsBuilder.build` read it again for `projectPath`. For these chats that is the
   worktree. Provider settings are stored per workspace folder, so a worktree has none, and the
   lookup gives the global default. Result: Codex, which the Claude path refuses.

The same lookup also builds the environment of the Claude process. With a global default that the
Claude path accepts (for example an API key or a third-party connection), the chat starts without
an error, but on the connection of the global default.

## Change

- `authWorkspaceOf` (workspace first, folder second) already existed for live sessions. It is now
  a shared helper, and the options builder uses it for the provider and the credential scope.
- A resume and a slash relaunch get only the folder from their caller. The adapter now adds the
  stored workspace of the session.
- The check of bot chats (`admitBotSession`) reads the provider for the same workspace as the
  query: the workspace of the caller, then the stored one, then the folder. A live chat is
  checked for the workspace of its own record.
- The working directory of the process does not change.

## Limits

- A session without a stored workspace still uses its folder.

## Follow-ups

- The provider switch (`ChatCarryOverService`) reads the provider for the session folder, and
  starts the new chat with that folder as its workspace. For a chat in a worktree it therefore
  uses the global default. This needs the workspace of the old chat in the offer, the check
  before the launch and the launch itself. It waits for pull request #2285, which changes the
  same file.
- On a resume, the admission uses the stored provider of the session, and the options builder
  uses the current provider of the workspace. The RPC resume refuses a mismatch
  (`resolveProviderProfileForWorkspace`, by reading only). Other callers were not checked. This
  is the same for chats in the workspace folder.
- The output style is still chosen for the folder (`sdk-query-options-builder.ts`), while the slash
  router uses the workspace.
