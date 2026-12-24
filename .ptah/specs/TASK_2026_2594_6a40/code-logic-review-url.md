APPROVED

Major — resolved. No new findings in 0139d41ae6..HEAD.

- ptah-cli-registry.ts:597,657,860 and helpers/ptah-cli-lane-key.ts:37–44
  With a saved main key, a custom URL and an empty, blank or placeholder lane slot,
  getProfile, testConnection and spawnAgent skip the main key and use "ollama".
  The direct path at ptah-cli-registry.ts:1292–1301,1437–1444,1591–1600 sends it
  to the trimmed override. An own key still selects https://ollama.com.
  A borrowed key also selects that fixed endpoint and cannot reach the override.

- ptah-cli-registry.ts:287–289 matches provider-env-resolver.ts:404–419.
  Electron phase-1-infra.ts:120–124 and cli-engine/src/lib/container.ts:665–669
  route provider.ollama-cloud.baseUrl to file settings via file-settings-keys.ts:550.
  VS Code config-manager.ts:49,106–116 adds the ptah namespace to the same key.

- D5b holds. ptah-cli-credential-source.ts:10–13 restricts explicit sharing to
  anthropic-api. Its main chat branch at provider-env-resolver.ts:271–275,346–358
  takes the host API key without applying a custom provider URL.

- ptah-cli-rpc.handlers.ts:352–356 and lane-model-listing.adapter.ts:285–306
  can still read the main key. provider-models.service.ts:832 invokes the registered
  fetcher without it. ollama-model-discovery.service.ts:244–262,371–376 lists
  custom daemon tags without that key and independently supplies the main key to
  ollama-cloud-metadata.service.ts:71,241,549 for https://ollama.com/api/tags.
  No wrong-host disclosure found. D8 remains deferred.

Both focused Jest suites passed (21 tests). Host wiring, profile and connection-test
routing were checked by source inspection. The new runtime case exercises spawnAgent.
