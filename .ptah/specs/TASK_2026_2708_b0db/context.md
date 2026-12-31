# Settings and keys on a paired device

## Goal

A paired device can change the same settings as the desktop. This task is one
part of a larger remote parity program. Approval settings follow in the next
part. The desktop behaviour stays the same.

## Decisions

- A key is write-only. No reply, push or error text contains a saved key.
- When a device changes the address of a provider, it sends the API key again in
  the same save. The host removes the old key before it writes the new address.
  The models address counts as an address, because the key goes there too.
- The host refuses an address change from a device when a CLI agent has its own
  key for that provider, and for providers that use a sign-in.
- `settings:set` accepts a fixed list of keys from a device
  (`REMOTE_WRITABLE_SETTING_KEYS`). Approval settings and external caller access
  are in `REMOTE_PERMISSION_SETTING_KEYS` and stay refused for now.
- `agent:setConfig` accepts the remaining fields from a device, except the
  automatic approval and external caller access fields.
- Provider account sign-in through a browser or a CLI stays on the desktop, and
  so do settings import and export.
- The UI asks the host which methods are available. It no longer uses a fixed
  test for a remote client. Controls for approval settings keep the fixed test.

## Methods opened (45)

- `agent:` installCli, setClaudeBuiltin
- `auth:` activateSavedCodexKey, clearWorkspaceOverride, codexLoginCancel, deleteStoredKey, saveSettings, setApiKey, setCodexActiveAccountConsent, setDirectAnthropicApiKey
- `config:` clearScopeOverride
- `embedder:` configure, key, settings
- `llm:` clearProviderBaseUrl, removeApiKey, setApiKey, setDefaultProvider, setProviderBaseUrl
- `provider:` addAccount, addCustomEntry, cancelAccountSignIn, piSettings, removeAccount, removeCustomEntry, renameAccount, revealAccountEmail, setAccountDefault, setAccountSelection, signOutAccount, updateCustomEntry
- `ptahCli:` create, delete, update
- `review:` clearBotToken, getBotIdentity, setBotToken, setPublicationPause, updateSettings
- `settings:` set
- `voice:` setApiKey, setConfig, setTtsConfig
- `webSearch:` deleteApiKey, setApiKey
