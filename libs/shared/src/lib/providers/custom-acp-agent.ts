import { z } from 'zod';

import { CUSTOM_PROVIDER_ID_PATTERN } from './custom-provider-id';

/** The settings key holding the whole array of custom ACP agents. */
export const CUSTOM_ACP_ENTRIES_SETTING_KEY = 'provider.customAcp.entries';

export const CUSTOM_ACP_MAX_ARGS = 64;
export const CUSTOM_ACP_MAX_ARG_LENGTH = 1024;
export const CUSTOM_ACP_MAX_NAME_LENGTH = 64;

const PROVIDER_ID_PREFIX = 'acp-';

export type CustomAcpProviderId = `${typeof PROVIDER_ID_PREFIX}${string}`;

export function customAcpProviderId(id: string): CustomAcpProviderId {
  return `${PROVIDER_ID_PREFIX}${id}`;
}

/** The agent id inside a custom ACP provider id, or undefined. */
export function parseCustomAcpProviderId(
  providerId: string,
): string | undefined {
  if (!providerId.startsWith(PROVIDER_ID_PREFIX)) return undefined;
  const id = providerId.slice(PROVIDER_ID_PREFIX.length);
  return CUSTOM_PROVIDER_ID_PATTERN.test(id) ? id : undefined;
}

/** Tests the shape only, so the id of a deleted agent still answers true. */
export function isCustomAcpProviderId(
  providerId: string,
): providerId is CustomAcpProviderId {
  return parseCustomAcpProviderId(providerId) !== undefined;
}

/** The protected-storage slots of one agent all start with this prefix. */
export function customAcpSecretKeyPrefix(id: string): string {
  return `ptah.acpAgents.env.${id}.`;
}

export function customAcpSecretKey(id: string, name: string): string {
  return `${customAcpSecretKeyPrefix(id)}${name}`;
}

const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DENIED_ENV_NAMES: ReadonlySet<string> = new Set([
  'PATH',
  'NODE_OPTIONS',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
]);
const DENIED_ENV_PREFIXES = ['DYLD_', 'ELECTRON_'] as const;

/**
 * True for a name that changes which code the agent process loads. The test
 * ignores case, because Windows reads `Path` and `PATH` as one variable.
 */
export function isDeniedCustomAcpEnvName(name: string): boolean {
  const upper = name.toUpperCase();
  return (
    DENIED_ENV_NAMES.has(upper) ||
    DENIED_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))
  );
}

/** True for a name that an agent entry may set. */
export function isAllowedCustomAcpEnvName(name: string): boolean {
  return ENV_NAME_PATTERN.test(name) && !isDeniedCustomAcpEnvName(name);
}

function hasNoNullCharacter(value: string): boolean {
  return !value.includes('\0');
}

function isAbsolutePath(command: string): boolean {
  return (
    command.startsWith('/') ||
    command.startsWith('\\\\') ||
    /^[A-Za-z]:[\\/]/.test(command)
  );
}

function isCommand(command: string): boolean {
  return (
    isAbsolutePath(command) ||
    (!/[\\/]/.test(command) && command !== '.' && command !== '..')
  );
}

const NULL_CHARACTER_MESSAGE = 'Value must not contain a null character';
const ENV_NAME_MESSAGE =
  'Use a valid variable name that does not change how the program loads';

/**
 * One user-defined ACP agent as stored in `provider.customAcp.entries`.
 *
 * `env` holds non-secret values only. `secretEnvNames` lists the variables
 * whose values are in protected storage under {@link customAcpSecretKey}.
 * The messages below never repeat an input value.
 */
export const CustomAcpAgentEntrySchema = z
  .object({
    id: z
      .string()
      .regex(
        CUSTOM_PROVIDER_ID_PATTERN,
        'Agent id must be lower-case alphanumeric with dashes',
      ),
    name: z.string().trim().min(1).max(CUSTOM_ACP_MAX_NAME_LENGTH),
    icon: z.string().optional(),
    command: z
      .string()
      .trim()
      .min(1)
      .refine(hasNoNullCharacter, NULL_CHARACTER_MESSAGE)
      .refine(
        isCommand,
        'Command must be an absolute path or a program name without a path',
      ),
    args: z
      .array(
        z
          .string()
          .max(CUSTOM_ACP_MAX_ARG_LENGTH)
          .refine(hasNoNullCharacter, NULL_CHARACTER_MESSAGE),
      )
      .max(CUSTOM_ACP_MAX_ARGS)
      .default([]),
    env: z
      .record(
        z.string(),
        z.string().refine(hasNoNullCharacter, NULL_CHARACTER_MESSAGE),
      )
      .refine(
        (env) => Object.keys(env).every(isAllowedCustomAcpEnvName),
        ENV_NAME_MESSAGE,
      )
      .default({}),
    secretEnvNames: z
      .array(z.string().refine(isAllowedCustomAcpEnvName, ENV_NAME_MESSAGE))
      .refine(
        (names) => new Set(names).size === names.length,
        'A variable name must not appear twice',
      )
      .default([]),
    backgroundUse: z.enum(['off', 'on']).default('off'),
    ptahTools: z.enum(['off', 'on']).default('off'),
    createdAt: z.string().optional(),
  })
  .refine(
    (entry) =>
      !entry.secretEnvNames.some((name) => Object.hasOwn(entry.env, name)),
    {
      path: ['secretEnvNames'],
      message: 'A variable must not be both secret and not secret',
    },
  );

export type CustomAcpAgentEntry = z.infer<typeof CustomAcpAgentEntrySchema>;

/** What a caller supplies: the fields that have a default are optional. */
export type CustomAcpAgentEntryInput = z.input<
  typeof CustomAcpAgentEntrySchema
>;
