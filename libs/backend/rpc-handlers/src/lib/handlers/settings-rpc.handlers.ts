/**
 * Settings RPC Handlers
 *
 * Handles `settings:get`, `settings:set`, `settings:export` and
 * `settings:import` for every host (VS Code, Electron, CLI). Native dialogs go
 * through `ISaveDialogProvider` (export) and `IUserInteraction.showOpenDialog?`
 * (import); the import file is read with `node:fs/promises` since every host
 * runs in a Node-capable process.
 *
 * `settings:get` / `settings:set` read and write ONE `ptah` configuration key
 * through `IWorkspaceProvider`, which transparently routes file-based keys to
 * `~/.ptah/settings.json`. They were `editor:getSetting` / `editor:updateSetting`
 * on the Electron-only editor handler; nothing about reading a setting is an
 * editor concern or needs the `editorHost` capability, so they moved here where
 * every host serves them.
 *
 * Platform-agnostic settings collection / import is delegated to
 * `SettingsExportService` and `SettingsImportService` from `@ptah-extension/agent-sdk`.
 *
 * Lifted from
 * `apps/ptah-electron/src/services/rpc/handlers/settings-rpc.handlers.ts` so all
 * three apps consume it via `registerAllRpcHandlers()`. The Electron-specific
 * `dialog.showMessageBox` plaintext warning is dropped — the renderer is the
 * appropriate place to present it (and already does).
 */

import {
  currentRpcSource,
  PermissionTransitionGuard,
  RemotePermissionRefusal,
} from '../remote-access';
import type { CliDetectionService } from '@ptah-extension/cli-agent-runtime';
import { permissionSettings } from '../remote-access/permission-fields';
import { injectable, inject } from 'tsyringe';
import {
  Logger,
  RpcHandler,
  RpcUserError,
  TOKENS,
} from '@ptah-extension/vscode-core';
import {
  BackgroundEligibilityService,
  SDK_TOKENS,
  countPopulatedSecrets,
} from '@ptah-extension/agent-sdk';
import type {
  SettingsExportService,
  SettingsImportService,
  PtahSettingsExport,
} from '@ptah-extension/agent-sdk';
import {
  PtahSettingsExportSchema,
  CURRENT_SETTINGS_EXPORT_VERSION,
} from './settings-export.schema';
import {
  parseSettingsGetParams,
  parseSettingsSetParams,
} from './settings-rpc.schema';
import {
  PLATFORM_TOKENS,
  isBrowserPolicySettingKey,
  isFileBasedSettingKey,
} from '@ptah-extension/platform-core';
import type {
  ISaveDialogProvider,
  IUserInteraction,
  IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  CUSTOM_ACP_ENTRIES_SETTING_KEY,
  VOICE_AGENT_PREFERENCES_KEY,
  VOICE_AGENT_PREFERENCES_LIMIT,
  voiceAgentPreferences,
  findAdvancedSetting,
  REMOTE_READABLE_SETTING_KEYS,
  validateAdvancedSettingValue,
} from '@ptah-extension/shared';
import type { BackgroundRole, RpcMethodName } from '@ptah-extension/shared';
import { findPackagedConflict } from '@ptah-extension/lane-routing';
import { SourceRegistrySchema } from '@ptah-extension/shared/schemas';
import { z } from 'zod';
import {
  assertBackgroundPinSaveable,
  BackgroundPinNotSaveableError,
} from './background-pin-save-guard';

const motionPreferenceSchema = z.enum(['always', 'system', 'reduce']);
const BENCHMARK_SOURCES_KEY = 'agentOrchestration.benchmarkSources';

function validateBenchmarkSources(value: unknown) {
  const parsed = SourceRegistrySchema.safeParse(value);
  if (!parsed.success)
    return invalidBenchmarkField(parsed.error.issues[0].path);
  const conflict = findPackagedConflict(parsed.data);
  if (conflict) return invalidBenchmarkField(conflict);
  return { success: true, value: parsed.data } as const;
}

function invalidBenchmarkField(path: readonly PropertyKey[]) {
  // Strict object schemas put unknown keys in issue details, never in the
  // schema path. Use only that path, with one-based positions for the UI.
  let field = BENCHMARK_SOURCES_KEY;
  for (const [index, key] of path.entries()) {
    if (typeof key === 'string') field += `.${key}`;
    if (typeof key === 'number') {
      field +=
        path[index - 1] === 'rows' ? ` (row ${key + 1})` : `[${key + 1}]`;
    }
  }
  return { success: false, error: `Invalid ${field}` } as const;
}
const SETUP_PAIR_KEYS = new Set(['setup.provider', 'setup.model']);
const BACKGROUND_PIN_ROLES: ReadonlyMap<string, BackgroundRole> = new Map([
  ['skills.enhancement.provider', 'enhancement'],
  ['memory.curatorProvider', 'memory-curator'],
  ['training.intern.provider', 'intern'],
  ['voice.refiner.provider', 'voice-refiner'],
]);

/**
 * File-based keys that `settings:set` refuses. Each one has its own RPC that
 * validates the value; the generic writer cannot, so it would save a shape
 * the owning service later reads as unset and still report success.
 * - `agentOrchestration.decisionModel`: saved by `agent:setConfig` through
 *   `DecisionModelConfig.setSelection`, which checks it against
 *   `DecisionModelSelectionSchema` (TASK_2026_646_136a).
 * - `setup.provider` and `setup.model`: validated and saved together by
 *   `wizard:set-setup-model`.
 * - `provider.ptah-pi.selection`: checked and saved by `provider:piSettings`.
 * - `provider.customAcp.entries`: names commands that the desktop starts, so
 *   only `CustomAcpAgentStore` writes it.
 *
 * The keys of the real-profile browser policy are refused too
 * (`isBrowserPolicySettingKey`): `browserProfile:save` writes them.
 */
const SETTINGS_SET_DENIED_KEYS: ReadonlySet<string> = new Set([
  'agentOrchestration.decisionModel',
  'provider.ptah-pi.selection',
  CUSTOM_ACP_ENTRIES_SETTING_KEY,
  ...SETUP_PAIR_KEYS,
]);

const REMOTE_SETTING_READ_ERROR = 'Could not read setting';

/** The model fields of the saved CLI agents; every other field is left out. */
const remoteCliAgents = z.array(
  z.object({
    id: z.string(),
    selectedModel: z.string().optional(),
    tierMappings: z
      .object({
        opus: z.string().optional(),
        sonnet: z.string().optional(),
        haiku: z.string().optional(),
      })
      .optional(),
  }),
);

/**
 * The `settings:get` answer for a remote caller. Only a listed key is
 * answered. The value is left out when the key's descriptor refuses it, or
 * when a key without a descriptor holds anything but a plain value.
 */
function remoteSettingAnswer(
  key: string,
  value: unknown,
): { success: true; value?: unknown } | { success: false; error: string } {
  if (!REMOTE_READABLE_SETTING_KEYS.includes(key))
    return { success: false, error: REMOTE_SETTING_READ_ERROR };
  if (key === 'ptahCliAgents')
    return { success: true, value: remoteCliAgents.parse(value ?? []) };
  const descriptor = findAdvancedSetting(key);
  const valid = descriptor
    ? validateAdvancedSettingValue(descriptor, value).ok
    : value === null || ['string', 'number', 'boolean'].includes(typeof value);
  return valid ? { success: true, value } : { success: true };
}

@injectable()
export class SettingsRpcHandlers {
  static readonly METHODS = [
    'settings:get',
    'settings:set',
    'settings:getMotion',
    'settings:setMotion',
    'settings:export',
    'settings:import',
  ] as const satisfies readonly RpcMethodName[];

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    @inject(SDK_TOKENS.SDK_SETTINGS_EXPORT)
    private readonly settingsExportService: SettingsExportService,
    @inject(SDK_TOKENS.SDK_SETTINGS_IMPORT)
    private readonly settingsImportService: SettingsImportService,
    @inject(TOKENS.SAVE_DIALOG_PROVIDER)
    private readonly saveDialogProvider: ISaveDialogProvider,
    @inject(PLATFORM_TOKENS.USER_INTERACTION)
    private readonly userInteraction: IUserInteraction,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspaceProvider: IWorkspaceProvider,
    @inject(BackgroundEligibilityService)
    private readonly backgroundEligibility: Pick<
      BackgroundEligibilityService,
      'decideRole'
    >,
    @inject(PermissionTransitionGuard)
    private readonly permissionGuard: PermissionTransitionGuard = new PermissionTransitionGuard(
      logger,
    ),
    @inject(TOKENS.CLI_DETECTION_SERVICE, { isOptional: true })
    private readonly cliDetection?: Pick<CliDetectionService, 'getAdapter'>,
  ) {}

  register(): void {
    this.registerGet();
    this.registerSet();
    this.registerMotion();
    this.registerExport();
    this.registerImport();

    this.logger.debug('Settings RPC handlers registered', {
      methods: [...SettingsRpcHandlers.METHODS],
    });
  }

  private registerMotion(): void {
    this.rpcHandler.registerMethod('settings:getMotion', async () => {
      if (!process.versions['electron'])
        return { success: false, error: 'unsupported' };
      try {
        const stored = this.workspaceProvider.getConfiguration(
          'ptah',
          'motionPreference',
        );
        const parsed = motionPreferenceSchema.safeParse(stored);
        return {
          success: true,
          preference: parsed.success ? parsed.data : 'always',
        };
      } catch (error: unknown) {
        this.logger.error(
          '[RPC] settings:getMotion failed',
          error instanceof Error ? error : new Error(String(error)),
        );
        return { success: false, error: 'Could not load Motion setting' };
      }
    });
    this.rpcHandler.registerMethod('settings:setMotion', async (rawParams) => {
      if (!process.versions['electron'])
        return { success: false, error: 'unsupported' };
      const parsed = z
        .object({ preference: motionPreferenceSchema })
        .safeParse(rawParams);
      if (!parsed.success)
        return { success: false, error: 'Invalid Motion setting' };
      try {
        await this.workspaceProvider.setConfiguration(
          'ptah',
          'motionPreference',
          parsed.data.preference,
        );
        return { success: true };
      } catch (error: unknown) {
        this.logger.error(
          '[RPC] settings:setMotion failed',
          error instanceof Error ? error : new Error(String(error)),
        );
        return { success: false, error: 'Could not save Motion setting' };
      }
    });
  }

  /**
   * settings:get — read one configuration value.
   *
   * `IWorkspaceProvider.getConfiguration` transparently routes file-based keys
   * to `~/.ptah/settings.json` and falls back to
   * `FILE_BASED_SETTINGS_DEFAULTS` for a key that has never been written, so an
   * unset key answers with its default rather than `undefined`.
   */
  private registerGet(): void {
    this.rpcHandler.registerMethod('settings:get', async (rawParams) => {
      const params = parseSettingsGetParams(rawParams);
      if (!params) {
        return { success: false, error: 'key is required' };
      }
      // A remote caller gets no raw error text (it can hold a local path) and
      // only a value that its descriptor accepts. The host keeps the full answer.
      const remote = currentRpcSource().kind === 'remote';
      try {
        const value = this.workspaceProvider.getConfiguration(
          'ptah',
          params.key,
        );
        if (params.key === BENCHMARK_SOURCES_KEY) {
          return validateBenchmarkSources(value);
        }
        if (params.key === VOICE_AGENT_PREFERENCES_KEY) {
          return { success: true, value: voiceAgentPreferences(value) ?? '' };
        }
        return remote
          ? remoteSettingAnswer(params.key, value)
          : { success: true, value };
      } catch (error: unknown) {
        if (params.key === BENCHMARK_SOURCES_KEY) {
          return { success: false, error: 'Could not read benchmark sources' };
        }
        if (params.key === VOICE_AGENT_PREFERENCES_KEY) {
          return {
            success: false,
            error: 'Could not read voice agent preferences',
          };
        }
        this.logger.error('[RPC] settings:get failed', {
          key: params.key,
          error: error instanceof Error ? error.message : String(error),
        } as unknown as Error);
        return {
          success: false,
          error: remote
            ? REMOTE_SETTING_READ_ERROR
            : error instanceof Error
              ? error.message
              : String(error),
        };
      }
    });
  }

  /**
   * settings:set — write one configuration value.
   *
   * The `isFileBasedSettingKey` guard is the write allow-list: only a key the
   * registry knows about may be written, so a renderer cannot mint arbitrary
   * entries in `~/.ptah/settings.json`. A key in `SETTINGS_SET_DENIED_KEYS`
   * is refused too: it must be saved through its own validating RPC.
   *
   * A key with an `ADVANCED_SETTINGS` descriptor is also value-checked: a
   * wrong type or an out-of-range value is refused with the descriptor's
   * plain-words message and nothing is written. Refusals are expected user
   * input, so they are returned without logging.
   */
  private registerSet(): void {
    this.rpcHandler.registerMethod('settings:set', async (rawParams) => {
      const source = currentRpcSource();
      const params = parseSettingsSetParams(rawParams);
      if (!params) {
        return { success: false, error: 'key is required' };
      }
      if (!isFileBasedSettingKey(params.key)) {
        return {
          success: false,
          error: `Setting key '${params.key}' is not writable`,
        };
      }
      if (
        SETTINGS_SET_DENIED_KEYS.has(params.key) ||
        isBrowserPolicySettingKey(params.key)
      ) {
        return {
          success: false,
          error: `Setting key '${params.key}' is not writable through settings:set; save it from its own settings row`,
        };
      }
      let value: unknown = params.value;
      if (params.key === BENCHMARK_SOURCES_KEY) {
        const checked = validateBenchmarkSources(value);
        if (!checked.success) return checked;
        value = checked.value;
      }
      if (params.key === VOICE_AGENT_PREFERENCES_KEY) {
        value = voiceAgentPreferences(value);
        if (value === null) {
          return {
            success: false,
            error: `Expected text up to ${VOICE_AGENT_PREFERENCES_LIMIT} characters`,
          };
        }
      }
      const setting = findAdvancedSetting(params.key);
      if (setting) {
        const checked = validateAdvancedSettingValue(setting, params.value);
        if (!checked.ok) {
          return { success: false, error: checked.error };
        }
        value = checked.value ?? undefined;
      }
      const apply = async () => {
        try {
          const role = BACKGROUND_PIN_ROLES.get(params.key);
          if (role) {
            await assertBackgroundPinSaveable(
              this.backgroundEligibility,
              role,
              value,
            );
          }
          if (
            params.key === BENCHMARK_SOURCES_KEY &&
            params.benchmarkBase !== undefined
          ) {
            // Compare normalized values in the same turn as the provider's cache update.
            const base = SourceRegistrySchema.safeParse(params.benchmarkBase);
            const current = SourceRegistrySchema.safeParse(
              this.workspaceProvider.getConfiguration('ptah', params.key),
            );
            if (
              !base.success ||
              !current.success ||
              JSON.stringify(base.data) !== JSON.stringify(current.data)
            ) {
              return { success: false, error: 'Benchmark sources changed' };
            }
          }
          await this.workspaceProvider.setConfiguration(
            'ptah',
            params.key,
            value,
          );
          return { success: true };
        } catch (error: unknown) {
          if (error instanceof RemotePermissionRefusal) throw error;
          if (params.key === BENCHMARK_SOURCES_KEY) {
            return {
              success: false,
              error: 'Could not save benchmark sources',
            };
          }
          if (params.key === VOICE_AGENT_PREFERENCES_KEY) {
            return {
              success: false,
              error: 'Could not save voice agent preferences',
            };
          }
          if (error instanceof BackgroundPinNotSaveableError) throw error;
          if (error instanceof RpcUserError) {
            return { success: false, error: error.message };
          }
          this.logger.error('[RPC] settings:set failed', {
            key: params.key,
            error: error instanceof Error ? error.message : String(error),
          } as unknown as Error);
          return {
            success: false,
            error:
              source.kind === 'remote'
                ? 'Could not save setting'
                : error instanceof Error
                  ? error.message
                  : String(error),
          };
        }
      };
      if (!permissionSettings.has(params.key)) return apply();
      return this.permissionGuard.serialize(
        source,
        'settings:set',
        async (tx) => {
          this.permissionGuard.evaluate(tx, 'settings:set', () => ({
            workspace: this.workspaceProvider,
            key: params.key,
            value,
            capabilities: (cli) =>
              this.cliDetection?.getAdapter(cli)?.capabilities(),
          }));
          return apply();
        },
      );
    });
  }

  /**
   * settings:export — collect, save through native dialog, return summary.
   */
  private registerExport(): void {
    this.rpcHandler.registerMethod('settings:export', async () => {
      try {
        const source = this.detectSource();
        const exportData =
          await this.settingsExportService.collectSettings(source);

        const jsonContent = JSON.stringify(exportData, null, 2);
        const filePath = await this.saveDialogProvider.showSaveAndWrite({
          defaultFilename: 'ptah-settings-export.json',
          filters: { 'JSON Files': ['json'] },
          title: 'Export Ptah Settings',
          content: Buffer.from(jsonContent, 'utf-8'),
        });

        if (!filePath) {
          this.logger.info('[RPC] settings:export cancelled by user');
          return { exported: false, cancelled: true };
        }

        const secretCount = countPopulatedSecrets(exportData);
        const configCount = Object.keys(exportData.config).length;

        this.logger.info('[RPC] settings:export completed', {
          filePath,
          secretCount,
          configCount,
        });

        return {
          exported: true,
          filePath,
          secretCount,
          configCount,
        };
      } catch (error) {
        this.logger.error(
          '[RPC] settings:export failed',
          error instanceof Error ? error : new Error(String(error)),
        );
        return {
          exported: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });
  }

  /**
   * settings:import — show open dialog, read file, delegate to service,
   * apply config values via IWorkspaceProvider.
   */
  private registerImport(): void {
    this.rpcHandler.registerMethod('settings:import', async () => {
      const source = currentRpcSource();
      try {
        if (!this.userInteraction.showOpenDialog) {
          this.logger.info(
            '[RPC] settings:import unavailable on this host (no showOpenDialog)',
          );
          return { cancelled: true };
        }

        const filePaths = await this.userInteraction.showOpenDialog({
          title: 'Import Ptah Settings',
          properties: ['openFile'],
        });

        if (filePaths.length === 0) {
          this.logger.info('[RPC] settings:import cancelled by user');
          return { cancelled: true };
        }

        const filePath = filePaths[0];

        const fs = await import('node:fs/promises');
        const fileContent = await fs.readFile(filePath, 'utf-8');

        if (!fileContent.trim()) {
          this.logger.warn('[RPC] settings:import - empty file selected', {
            filePath,
          });
          return {
            cancelled: false,
            result: {
              imported: [],
              skipped: [],
              errors: ['Selected file is empty'],
            },
          };
        }

        let parsedData: unknown;
        try {
          parsedData = JSON.parse(fileContent);
        } catch {
          this.logger.warn('[RPC] settings:import - malformed JSON');
          return {
            cancelled: false,
            result: {
              imported: [],
              skipped: [],
              errors: ['Malformed JSON'],
            },
          };
        }

        if (!parsedData || typeof parsedData !== 'object') {
          return {
            cancelled: false,
            result: {
              imported: [],
              skipped: [],
              errors: ['File does not contain a valid JSON object'],
            },
          };
        }
        const parseResult = PtahSettingsExportSchema.safeParse(parsedData);
        if (!parseResult.success) {
          this.logger.warn('[RPC] settings:import - schema validation failed', {
            filePath,
            issues: parseResult.error.issues.map((i) => ({
              path: i.path,
              code: i.code,
            })),
          });
          return {
            cancelled: false,
            result: {
              imported: [],
              skipped: [],
              errors: [
                'The selected file is not a valid Ptah settings export.',
              ],
            },
          };
        }

        const validated = parseResult.data;
        if (validated.version > CURRENT_SETTINGS_EXPORT_VERSION) {
          this.logger.warn('[RPC] settings:import - export version too high', {
            fileVersion: validated.version,
            currentVersion: CURRENT_SETTINGS_EXPORT_VERSION,
          } as unknown as Error);
          return {
            cancelled: false,
            result: {
              imported: [],
              skipped: [],
              errors: [
                `Unsupported settings export version: ${validated.version}. ` +
                  `This export was produced by a newer version of Ptah. ` +
                  `Update Ptah to import it.`,
              ],
            },
          };
        }
        // Preflight before the import service can mutate any other setting.
        if (Object.hasOwn(validated.config, BENCHMARK_SOURCES_KEY)) {
          const checked = validateBenchmarkSources(
            validated.config[BENCHMARK_SOURCES_KEY],
          );
          if (!checked.success) {
            return {
              cancelled: false,
              result: { imported: [], skipped: [], errors: [checked.error] },
            };
          }
          validated.config[BENCHMARK_SOURCES_KEY] = checked.value;
        }
        const exportData = validated as unknown as PtahSettingsExport;
        return await this.permissionGuard.serialize(
          source,
          'settings:import',
          async (tx) => {
            this.permissionGuard.evaluate(tx, 'settings:import', () => ({}));
            const importResult =
              await this.settingsImportService.importSettings(exportData);
            if (
              exportData.config &&
              Object.keys(exportData.config).length > 0
            ) {
              for (const [key, value] of Object.entries(exportData.config)) {
                if (key === 'provider.ptah-pi.selection') {
                  importResult.errors.push(
                    `config:${key}: Choose the model in Pi settings.`,
                  );
                  continue;
                }
                if (key === CUSTOM_ACP_ENTRIES_SETTING_KEY) {
                  importResult.errors.push(
                    `config:${key}: Add custom agents in their own settings screen.`,
                  );
                  continue;
                }
                if (SETUP_PAIR_KEYS.has(key)) {
                  importResult.errors.push(
                    `config:${key}: Save the Setup provider and model together from their settings row.`,
                  );
                  continue;
                }
                if (isBrowserPolicySettingKey(key)) {
                  importResult.errors.push(
                    `config:${key}: Change browser profiles in their own settings screen.`,
                  );
                  continue;
                }
                try {
                  const role = BACKGROUND_PIN_ROLES.get(key);
                  if (role) {
                    await assertBackgroundPinSaveable(
                      this.backgroundEligibility,
                      role,
                      value,
                    );
                  }
                  await this.workspaceProvider.setConfiguration(
                    'ptah',
                    key,
                    value,
                  );
                  const configKey = `config:${key}`;
                  const skippedIdx = importResult.skipped.findIndex(
                    (s) => s === configKey || s.startsWith(`${configKey} (`),
                  );
                  if (skippedIdx !== -1) {
                    importResult.skipped.splice(skippedIdx, 1);
                  }
                  importResult.imported.push(configKey);
                } catch (configError) {
                  if (key === BENCHMARK_SOURCES_KEY) {
                    importResult.errors.push(
                      'Could not save benchmark sources',
                    );
                    continue;
                  }
                  importResult.errors.push(
                    `config:${key}: ${
                      configError instanceof Error
                        ? configError.message
                        : String(configError)
                    }`,
                  );
                }
              }
              this.logger.info('[RPC] Config values imported', {
                count: Object.keys(exportData.config).length,
              });
            }

            this.logger.info('[RPC] settings:import completed', {
              filePath,
              imported: importResult.imported.length,
              skipped: importResult.skipped.length,
              errors: importResult.errors.length,
            });
            return {
              cancelled: false,
              result: importResult,
            };
          },
        );
      } catch (error) {
        if (error instanceof RemotePermissionRefusal) throw error;
        this.logger.error(
          '[RPC] settings:import failed',
          error instanceof Error ? error : new Error(String(error)),
        );
        return {
          cancelled: false,
          result: {
            imported: [],
            skipped: [],
            errors: [error instanceof Error ? error.message : String(error)],
          },
        };
      }
    });
  }

  /**
   * Detect the host platform from runtime characteristics so the export
   * carries the correct `source` field. We avoid taking another DI token
   * just for this; the renderer treats the value as informational.
   */
  private detectSource(): 'vscode' | 'electron' | 'cli' {
    if (
      typeof process !== 'undefined' &&
      typeof process.versions === 'object' &&
      typeof (process.versions as { electron?: string }).electron === 'string'
    ) {
      return 'electron';
    }
    if (typeof process !== 'undefined' && process.env['VSCODE_PID']) {
      return 'vscode';
    }
    return 'cli';
  }
}
