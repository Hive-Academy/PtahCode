import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  UUID_REGEX,
  type InlineImageAttachment,
} from '@ptah-extension/shared';
import type {
  ClaimAdmission,
  ClaimedUpload,
  RemoteUploadClaims,
} from '@ptah-extension/remote-access';

/** The store operations one remote message needs before its dispatch. */
export type AttachmentClaims = Pick<
  RemoteUploadClaims,
  | 'deviceRef'
  | 'claimMessage'
  | 'admit'
  | 'releaseClaim'
  | 'resolveUploadPath'
>;

/**
 * `ok: true` dispatches `params`; `claimId` is set when the call claimed
 * uploads, and only then is its dispatch outcome reported to the store.
 */
export type AttachmentRewrite =
  | { ok: true; params: unknown; claimId?: string }
  | { ok: false };

type RefMethod = ClaimAdmission['method'];

/**
 * The one object of each method's params that may hold `files` and `images`
 * refs (P2-D23): `options` of `chat:start`, the params of `chat:continue`,
 * `turn` of `agent:sendMessage` (`agent-message-rpc.handlers.ts` `turnSchema`).
 */
const REF_HOLDER: Readonly<Record<RefMethod, string | undefined>> = {
  'chat:start': 'options',
  'chat:continue': undefined,
  'agent:sendMessage': 'turn',
};
const REF_KEYS: ReadonlySet<string> = new Set(['files', 'images']);
const FILE_REF = /^ptah-upload:[0-9a-f-]{36}$/;
const FILE_REF_PREFIX = 'ptah-upload:';
/** The id space of `RemoteUploadStore` (`randomUUID`), as a file ref carries it. */
const UPLOAD_ID = /^[0-9a-f-]{36}$/;

const REFUSED: AttachmentRewrite = { ok: false };

type Plain = Record<string, unknown>;
function isPlain(value: unknown): value is Plain {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isRefMethod(method: string): method is RefMethod {
  return Object.hasOwn(REF_HOLDER, method);
}

/** True when a `files` or `images` key sits anywhere other than `holder`. */
function hasMisplacedRefKey(params: Plain, holder: Plain | undefined): boolean {
  const pending: unknown[] = [params];
  while (pending.length > 0) {
    const value = pending.pop();
    if (Array.isArray(value)) {
      pending.push(...value);
      continue;
    }
    if (!isPlain(value)) continue;
    for (const [key, child] of Object.entries(value)) {
      if (REF_KEYS.has(key) && value !== holder) return true;
      pending.push(child);
    }
  }
  return false;
}

/** Upload ids of a `files` value, or `undefined` when it is not a ref list. */
function fileIds(value: unknown): string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const ids: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !FILE_REF.test(entry)) return undefined;
    ids.push(entry.slice(FILE_REF_PREFIX.length));
  }
  return ids;
}

/** Upload ids of an `images` value whose every entry is exactly `{ uploadId }`. */
function imageIds(value: unknown): string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const ids: string[] = [];
  for (const entry of value) {
    if (!isPlain(entry)) return undefined;
    const keys = Object.keys(entry);
    const id = entry['uploadId'];
    if (keys.length !== 1 || typeof id !== 'string' || !UPLOAD_ID.test(id))
      return undefined;
    ids.push(id);
  }
  return ids;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/**
 * The owning message recorded at admission (P2-D28, retention addendum D1,
 * D6). A start keeps the caller's id when it is a UUID and otherwise gets a
 * host-minted one; the caller writes it into the dispatched params so the
 * start's own terminal reports it.
 */
function admissionOf(method: RefMethod, params: Plain): ClaimAdmission | undefined {
  const { tabId, sessionId, clientMessageId, queueIntent } = params;
  switch (method) {
    case 'chat:start':
      if (!nonEmptyString(tabId)) return undefined;
      return {
        method,
        tabId,
        clientMessageId:
          typeof clientMessageId === 'string' &&
          UUID_REGEX.test(clientMessageId)
            ? clientMessageId
            : randomUUID(),
      };
    case 'chat:continue': {
      // A remote continue that carries refs needs its exact message key.
      if (
        !nonEmptyString(tabId) ||
        !nonEmptyString(sessionId) ||
        !nonEmptyString(clientMessageId)
      )
        return undefined;
      // A `queueIntent` repeat may share its id with a live claim (D6).
      return queueIntent === 'next-turn'
        ? { method, tabId, sessionId, clientMessageId, queueIntent: true }
        : { method, tabId, sessionId, clientMessageId };
    }
    case 'agent:sendMessage':
      return { method };
  }
}

function claimedById(uploads: readonly ClaimedUpload[]) {
  return new Map(uploads.map((upload) => [upload.uploadId, upload]));
}

async function inlineImage(
  claims: Pick<AttachmentClaims, 'resolveUploadPath'>,
  upload: ClaimedUpload | undefined,
): Promise<InlineImageAttachment> {
  // The store records a media type for every published image; an image
  // without one is refused rather than sent with a guessed type.
  if (upload?.mediaType === undefined)
    throw new Error('Claimed image has no media type');
  // The bytes never leave this call, so they are read through the guard's
  // symlink-free real path, as the store's own file effects are.
  const bytes = await readFile(await claims.resolveUploadPath(upload.path));
  return { data: bytes.toString('base64'), mediaType: upload.mediaType };
}

/**
 * Remote attachment refs (P2-D23). For `chat:start`, `chat:continue` and
 * `agent:sendMessage`, a `files` entry must be `ptah-upload:<id>` and an
 * `images` entry exactly `{ uploadId }`, both at the method's one ref
 * location; anything else, including a raw host path or inline image bytes,
 * refuses the whole call before the store is touched. A valid ref set is then
 * claimed in one synchronous step (no `await` precedes it, so a concurrent
 * dispatch with an overlapping ref finds it already claimed), admitted, and
 * rewritten: images become inline bytes but stay claimed until the dispatch
 * outcome is known (the store deletes them once the request is admitted),
 * files become host paths that stay claimed until the message's release
 * trigger. Every claimed path first passes the upload-root symlink guard; a
 * refusal or a read failure releases the whole claim. Every other method
 * passes through unchanged.
 */
export async function rewriteRemoteAttachments(
  method: string,
  params: unknown,
  claims: AttachmentClaims | undefined,
  deviceId: string,
): Promise<AttachmentRewrite> {
  if (!isRefMethod(method) || !isPlain(params)) return { ok: true, params };
  const holderKey = REF_HOLDER[method];
  const holderValue = holderKey === undefined ? params : params[holderKey];
  const holder = isPlain(holderValue) ? holderValue : undefined;
  if (hasMisplacedRefKey(params, holder)) return REFUSED;
  if (holder === undefined) return { ok: true, params };
  const files = fileIds(holder['files']);
  const images = imageIds(holder['images']);
  if (files === undefined || images === undefined) return REFUSED;
  const ids = [...files, ...images];
  if (ids.length === 0) return { ok: true, params };
  if (new Set(ids).size !== ids.length) return REFUSED;
  const admission = admissionOf(method, params);
  if (admission === undefined || claims === undefined) return REFUSED;

  const claim = claims.claimMessage(claims.deviceRef(deviceId), {
    files,
    images,
  });
  if (!claim.ok) return REFUSED;
  const { claimId } = claim;
  if (!claims.admit(claimId, admission)) {
    claims.releaseClaim(claimId);
    return REFUSED;
  }

  const claimedFiles = claimedById(claim.files);
  const claimedImages = claimedById(claim.images);
  let paths: string[];
  let inline: InlineImageAttachment[];
  try {
    [paths, inline] = await Promise.all([
      Promise.all(
        files.map(async (id) => {
          const upload = claimedFiles.get(id);
          if (upload === undefined) throw new Error('Claimed file is missing');
          // The ancestor/leaf symlink check refuses a substitution already
          // made before dispatch; the recorded path is still the one
          // forwarded, since retention matches turn files by it under the
          // configured root (`remote-upload-retention.ts`).
          await claims.resolveUploadPath(upload.path);
          return upload.path;
        }),
      ),
      Promise.all(images.map((id) => inlineImage(claims, claimedImages.get(id)))),
    ]);
  } catch {
    // Not swallowed: the caller refuses the call with REMOTE_FORBIDDEN, and
    // the whole claim is freed so nothing half-succeeds.
    claims.releaseClaim(claimId);
    return REFUSED;
  }

  const rewritten: Plain = { ...holder };
  if (holder['files'] !== undefined) rewritten['files'] = paths;
  if (holder['images'] !== undefined) rewritten['images'] = inline;
  if (holderKey === undefined) return { ok: true, claimId, params: rewritten };
  const outer: Plain = { ...params, [holderKey]: rewritten };
  // The start's consumer terminal reports this id (`ChatStartParams.clientMessageId`).
  if (admission.method === 'chat:start')
    outer['clientMessageId'] = admission.clientMessageId;
  return { ok: true, claimId, params: outer };
}
