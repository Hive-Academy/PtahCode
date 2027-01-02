import type { ISettingsStore } from '../ports/settings-store.interface';
import {
  AUTH_METHOD_DEF,
  ANTHROPIC_PROVIDER_ID_DEF,
} from '../schema/auth-schema';
import { providerSelectedModelDef } from '../schema/provider-schema';
import { ComputedSettingHandle } from './computed-setting-handle';
import { activeProviderAuthKey } from './active-provider-auth-key';
import { BaseSettingsRepository } from './base-repository';
import type { WorkspaceScopeResolver } from '../scope/workspace-scope-resolver';

/**
 * Typed accessor for model selection settings.
 *
 * The `selectedModel` handle resolves to the provider-specific key at runtime:
 *   `provider.<authKey>.selectedModel`
 * where `authKey` is computed from current authMethod + anthropicProviderId.
 *
 * Usage:
 *   const model = container.resolve<ModelSettings>(SETTINGS_TOKENS.MODEL_SETTINGS);
 *   const id = model.selectedModel.get();   // '' means "use provider default"
 *   await model.selectedModel.set('claude-opus-4-5');
 */
export class ModelSettings extends BaseSettingsRepository {
  /** Model identifier for the currently-active provider. Empty = use provider default. */
  readonly selectedModel: ComputedSettingHandle<string>;

  private readonly resolver?: WorkspaceScopeResolver;

  constructor(store: ISettingsStore, resolver?: WorkspaceScopeResolver) {
    super(store);
    this.resolver = resolver;

    const resolveKey = () =>
      `provider.${activeProviderAuthKey(store, resolver)}.selectedModel`;

    this.selectedModel = new ComputedSettingHandle(
      store,
      providerSelectedModelDef('apiKey'),
      resolveKey,
      AUTH_METHOD_DEF.key,
      ANTHROPIC_PROVIDER_ID_DEF.key,
      resolver,
    );
  }

  /**
   * The stored model of the workspace at `workspacePath`, for the provider of
   * that workspace. `selectedModel.get()` answers for the ACTIVE workspace,
   * which is not the workspace of a session that runs in the background.
   */
  selectedModelForPath(workspacePath: string): string {
    const authKey = activeProviderAuthKey(
      this.store,
      this.resolver,
      workspacePath,
    );
    const def = providerSelectedModelDef(authKey);
    const raw = this.resolver
      ? this.resolver.readForPath<unknown>(
          def.key,
          workspacePath,
          def.appScopable === true,
        )
      : this.store.readGlobal<unknown>(def.key);
    const parsed = def.schema.safeParse(raw);
    return parsed.success ? parsed.data : def.default;
  }
}
