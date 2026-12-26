#!/usr/bin/env node
// Microsoft Store submission helper for the `store` job of
// .github/workflows/publish-electron.yml.
//
// It speaks the Microsoft Store Submission API directly
// (https://learn.microsoft.com/windows/uwp/monetize/manage-app-submissions)
// instead of the product-scoped `msstore` CLI (issue #1678): `upload` resolves
// or creates the pending submission ONCE and every later GET/PUT/commit/status
// call is addressed to exactly that submission id, so a second draft, or a
// draft changed in Partner Center during the job, cannot redirect a later call
// to a different submission than the one that was validated.
//
// Commands:
//   upload        Create a fresh pending submission and upload the package.
//   check-legacy  Verify the upload and supersede a legacy-extension package.
//   commit        Commit the pinned submission and wait for its status.
//   status        Print the pinned submission's status.
//
// Credentials come from the environment, never from argv and never to output:
//   MSSTORE_TENANT_ID, MSSTORE_CLIENT_ID, MSSTORE_CLIENT_SECRET,
//   MSSTORE_PRODUCT_ID
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_API_BASE_URL = 'https://manage.devcenter.microsoft.com/v1.0/my';
const DEFAULT_LOGIN_BASE_URL = 'https://login.microsoftonline.com';
const DEV_CENTER_SCOPE = 'https://manage.devcenter.microsoft.com/.default';

// Statuses that mean "the commit is still being processed".
const PENDING_COMMIT_STATUSES = ['PendingCommit', 'CommitStarted'];
// A verified handoff: certification or later, including PendingPublication (a
// successful handoff only waiting on a manual/scheduled publish).
const ACCEPTED_COMMIT_STATUSES = [
  'PreProcessing',
  'Certification',
  'Release',
  'Publishing',
  'Published',
  'PendingPublication',
];
// 'Canceled' does not end in 'Failed' and must not pass the accepted check.
const REJECTED_COMMIT_STATUSES = ['Canceled'];

// The package statuses that count as "this run's upload is active".
const ACTIVE_PACKAGE_STATUSES = ['PendingUpload', 'Uploaded'];

class StoreError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StoreError';
  }
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

/**
 * Summarizes an HTTP failure without ever echoing a raw body: bodies can carry
 * signed upload URLs (fileUploadUrl) and tokens.
 */
function describeHttpFailure(response, bodyText) {
  let detail = '';
  if (bodyText) {
    try {
      const parsed = JSON.parse(bodyText);
      const code = parsed.code || parsed.error?.code || parsed.error;
      const message = parsed.message;
      if (code || message) {
        detail = ` (${[code, message].filter(Boolean).join(': ')})`;
      }
    } catch {
      // Not JSON: say nothing about the body.
    }
  }
  return `HTTP ${response.status}${detail}`;
}

/**
 * Obtains an Azure AD token for the Store Submission API through the client
 * credentials grant. The client secret is only ever sent in the request body.
 */
async function fetchAccessToken({
  tenantId,
  clientId,
  clientSecret,
  fetchImpl = fetch,
  loginBaseUrl = DEFAULT_LOGIN_BASE_URL,
} = {}) {
  if (
    !isNonEmptyString(tenantId) ||
    !isNonEmptyString(clientId) ||
    !isNonEmptyString(clientSecret)
  ) {
    throw new StoreError(
      'MSSTORE_TENANT_ID, MSSTORE_CLIENT_ID and MSSTORE_CLIENT_SECRET must all be set.',
    );
  }
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
    scope: DEV_CENTER_SCOPE,
  });
  let response;
  try {
    response = await fetchImpl(
      `${loginBaseUrl}/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      },
    );
  } catch (error) {
    throw new StoreError(`Azure AD token request failed: ${error.message}`);
  }
  const text = await response.text();
  if (!response.ok) {
    let code = '';
    try {
      code = JSON.parse(text).error || '';
    } catch {
      // Not JSON: say nothing about the body.
    }
    throw new StoreError(
      `Azure AD token request failed with HTTP ${response.status}${code ? ` (${code})` : ''}. ` +
        'Check MSSTORE_TENANT_ID, MSSTORE_CLIENT_ID and MSSTORE_CLIENT_SECRET.',
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new StoreError('Azure AD token response was not JSON.');
  }
  if (!isNonEmptyString(parsed.access_token)) {
    throw new StoreError('Azure AD token response contained no access_token.');
  }
  return parsed.access_token;
}

/**
 * Thin Microsoft Store Submission API client. Submission-scoped methods always
 * build their path from an explicit submission id; there is no "pending
 * submission for this product" lookup after a draft has been created.
 */
class SubmissionClient {
  constructor({
    accessToken,
    productId,
    fetchImpl = fetch,
    apiBaseUrl = DEFAULT_API_BASE_URL,
  } = {}) {
    if (!isNonEmptyString(accessToken))
      throw new StoreError('A Submission API access token is required.');
    if (!isNonEmptyString(productId))
      throw new StoreError('MSSTORE_PRODUCT_ID must be set.');
    this.accessToken = accessToken;
    this.productId = productId;
    this.fetchImpl = fetchImpl;
    this.apiBaseUrl = apiBaseUrl;
  }

  applicationPath() {
    return `/applications/${encodeURIComponent(this.productId)}`;
  }

  submissionPath(submissionId) {
    if (!isNonEmptyString(submissionId)) {
      throw new StoreError(
        'A submission id is required; refusing a product-scoped call.',
      );
    }
    return `${this.applicationPath()}/submissions/${encodeURIComponent(submissionId)}`;
  }

  async request(method, requestPath, body) {
    const headers = {
      Authorization: `Bearer ${this.accessToken}`,
      Accept: 'application/json',
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await this.fetchImpl(`${this.apiBaseUrl}${requestPath}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new StoreError(
        `${method} ${requestPath} failed with ${describeHttpFailure(response, text)}`,
      );
    }
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new StoreError(
        `${method} ${requestPath} returned a non-JSON response.`,
      );
    }
  }

  getApplication() {
    return this.request('GET', this.applicationPath());
  }

  createSubmission() {
    // isMinimalResponse=true mirrors the msstore CLI: the draft is read in
    // full afterwards through getSubmission.
    return this.request(
      'POST',
      `${this.applicationPath()}/submissions?isMinimalResponse=true`,
    );
  }

  getSubmission(submissionId) {
    return this.request('GET', this.submissionPath(submissionId));
  }

  updateSubmission(submissionId, submission) {
    return this.request('PUT', this.submissionPath(submissionId), submission);
  }

  deleteSubmission(submissionId) {
    return this.request('DELETE', this.submissionPath(submissionId));
  }

  commitSubmission(submissionId) {
    return this.request('POST', `${this.submissionPath(submissionId)}/commit`);
  }

  getSubmissionStatus(submissionId) {
    return this.request('GET', `${this.submissionPath(submissionId)}/status`);
  }
}

// ---------------------------------------------------------------------------
// ZIP writing: the Store takes packages as a ZIP uploaded to the submission's
// SAS URL. Entries are stored (not deflated) - the package is already
// compressed - which keeps this dependency-free.

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Builds a ZIP archive with one stored entry per `{ name, data }` item. Fixed
 * DOS timestamp (1980-01-01) so the same input gives the same bytes.
 */
function createZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(String(entry.name).replace(/\\/g, '/'), 'utf8');
    const data = Buffer.isBuffer(entry.data)
      ? entry.data
      : Buffer.from(entry.data);
    const checksum = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed to extract
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(0, 10); // mod time
    local.writeUInt16LE(0x21, 12); // mod date: 1980-01-01
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28); // extra length
    locals.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10); // stored
    central.writeUInt16LE(0, 12); // mod time
    central.writeUInt16LE(0x21, 14); // mod date
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42); // relative offset of the local header
    centrals.push(central, name);

    offset += local.length + name.length + data.length;
  }
  const centralDirectory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralDirectory, end]);
}

// ---------------------------------------------------------------------------
// Submission helpers.

/**
 * The update endpoint requires minimumDirectXVersion/minimumSystemRam on every
 * package entry (ignored for Windows 10+ packages, but required).
 */
function normalizePackage(pkg) {
  return {
    ...pkg,
    minimumDirectXVersion: pkg.minimumDirectXVersion || 'None',
    minimumSystemRam: pkg.minimumSystemRam || 'None',
  };
}

/**
 * Stages `packageName` in a submission: a same-extension entry is replaced
 * (PendingUpload) or superseded (PendingDelete), exactly like msstore's
 * publish did, and the new package is added as PendingUpload. A package under
 * another extension is left alone for checkLegacyPackage.
 */
function stagePackage(submission, packageName) {
  const extension = path.extname(packageName).toLowerCase();
  const packages = Array.isArray(submission.applicationPackages)
    ? submission.applicationPackages
    : [];
  const next = [];
  for (const pkg of packages) {
    const sameExtension =
      path.extname(String(pkg.fileName || '')).toLowerCase() === extension;
    if (!sameExtension) {
      next.push(normalizePackage(pkg));
    } else if (pkg.fileStatus === 'PendingUpload') {
      // Never uploaded: drop it instead of superseding it.
    } else {
      next.push(normalizePackage({ ...pkg, fileStatus: 'PendingDelete' }));
    }
  }
  next.push({
    fileName: packageName,
    fileStatus: 'PendingUpload',
    minimumDirectXVersion: 'None',
    minimumSystemRam: 'None',
  });
  return { ...submission, applicationPackages: next };
}

/**
 * Lists listing images the submission references but has not uploaded. The
 * bundle would have to contain their bytes, which this script does not
 * download - fail closed instead of uploading an incomplete ZIP.
 */
function pendingImageLabels(submission) {
  const labels = [];
  for (const [locale, listing] of Object.entries(submission.listings || {})) {
    for (const image of listing?.baseListing?.images || []) {
      if (image?.fileStatus === 'PendingUpload') {
        labels.push(`${locale}:${image.imageType || 'image'}`);
      }
    }
  }
  return labels;
}

/**
 * Uploads `data` to the submission's SAS URL. The URL (a signed credential) is
 * never included in an error message or log line.
 */
async function uploadToBlob(uploadUrl, data, fetchImpl = fetch) {
  if (!isNonEmptyString(uploadUrl)) {
    throw new StoreError(
      'The submission has no fileUploadUrl; refusing to upload.',
    );
  }
  // '+' in a SAS signature is a literal plus, not a space.
  const url = uploadUrl.replace(/\+/g, '%2B');
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'PUT',
      headers: {
        'x-ms-blob-type': 'BlockBlob',
        'Content-Type': 'application/zip',
      },
      body: data,
    });
  } catch (error) {
    throw new StoreError(`Package upload failed: ${error.message}`);
  }
  if (!response.ok) {
    const code = response.headers?.get?.('x-ms-error-code') || '';
    throw new StoreError(
      `Package upload failed with HTTP ${response.status}${code ? ` (${code})` : ''}.`,
    );
  }
}

/**
 * Ensures a fresh pending submission exists (reseeded from the last published
 * one, like msstore publish), stages the package, and uploads its ZIP.
 * Returns the pinned submission id; it never commits.
 */
async function uploadPackage({
  client,
  packagePath,
  fetchImpl = fetch,
  readFile = fs.readFileSync,
  log,
} = {}) {
  if (!isNonEmptyString(packagePath))
    throw new StoreError('--package is required.');
  const packageName = path.basename(packagePath);
  const packageData = readFile(packagePath);

  const app = await client.getApplication();
  if (!app || !isNonEmptyString(app.lastPublishedApplicationSubmission?.id)) {
    throw new StoreError(
      'The product has no published submission. Complete the first Store submission manually in Partner Center; there is nothing to supersede yet.',
    );
  }
  const pendingId = app.pendingApplicationSubmission?.id;
  if (isNonEmptyString(pendingId)) {
    // A draft left by an earlier run is reseeded from the last published
    // submission, so stale packages/edits cannot leak into this release.
    await client.deleteSubmission(pendingId);
  }

  const created = await client.createSubmission();
  if (!created || !isNonEmptyString(created.id)) {
    throw new StoreError(
      'Creating the Store submission returned no submission id.',
    );
  }
  const submissionId = created.id;

  const submission = await client.getSubmission(submissionId);
  if (!submission || submission.id !== submissionId) {
    throw new StoreError(
      `Reading Submission ${submissionId} returned a different submission; refusing to continue.`,
    );
  }
  if (submission.status !== 'PendingCommit') {
    throw new StoreError(
      `Submission ${submissionId} is '${submission.status || '<missing>'}', expected 'PendingCommit'; refusing to stage a package in it.`,
    );
  }
  const pendingImages = pendingImageLabels(submission);
  if (pendingImages.length > 0) {
    throw new StoreError(
      `Submission ${submissionId} references listing image(s) pending upload (${pendingImages.join(', ')}); ` +
        'this script only bundles packages. Upload them in Partner Center first.',
    );
  }

  const staged = stagePackage(submission, packageName);
  const updated = await client.updateSubmission(submissionId, staged);
  if (!updated || updated.id !== submissionId) {
    throw new StoreError(
      `Updating Submission ${submissionId} returned a different submission; refusing to upload.`,
    );
  }

  const zip = createZip([{ name: packageName, data: packageData }]);
  await uploadToBlob(
    updated.fileUploadUrl || submission.fileUploadUrl,
    zip,
    fetchImpl,
  );

  log?.summary(
    `### Microsoft Store\nPackage \`${packageName}\` uploaded to Submission \`${submissionId}\` (not committed).`,
  );
  return { submissionId, packageName };
}

/**
 * Parses a 3- or 4-segment numeric package version and pads it to the Store's
 * 4-segment form. Anything else is null: an ambiguous version must never
 * authorize deleting a package.
 */
function parsePaddedVersion(value) {
  if (typeof value !== 'string' || !/^\d+(?:\.\d+){2,3}$/.test(value))
    return null;
  const segments = value.split('.').map(Number);
  if (
    !segments.every((segment) => Number.isSafeInteger(segment) && segment >= 0)
  )
    return null;
  while (segments.length < 4) segments.push(0);
  return segments;
}

function compareVersions(left, right) {
  for (let i = 0; i < 4; i++) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

/**
 * Reads the pinned submission once, proves this run's upload is active in it,
 * and (commit mode only) marks a legacy-extension package PendingDelete,
 * re-reads the same submission and proves each targeted package is gone.
 * Fails closed on anything unreadable or unverifiable.
 */
async function checkLegacyPackage({
  client,
  submissionId,
  packageName,
  newVersion,
  architecture,
  mode,
  log,
} = {}) {
  if (!isNonEmptyString(submissionId))
    throw new StoreError('--submission-id is required.');
  if (!isNonEmptyString(packageName))
    throw new StoreError('--package is required.');
  const commitMode = mode === 'commit';

  const failClosed = (message) => {
    if (commitMode) {
      log?.error(message);
      log?.summary(`### Legacy package check failed\n${message}`);
      throw new StoreError(message);
    }
    log?.warning(message);
    log?.summary(`### Legacy package check warning\n${message}`);
    return { outcome: 'warned' };
  };

  let submission;
  try {
    submission = await client.getSubmission(submissionId);
  } catch (error) {
    return failClosed(
      `Could not read Submission ${submissionId}: ${error.message}. Refusing to assume no legacy package is present.`,
    );
  }

  // ApplicationPackages is nullable; a null list, or an entry without a
  // readable fileName, must not silently count as "zero legacy packages".
  const packages =
    submission &&
    Object.prototype.hasOwnProperty.call(submission, 'applicationPackages')
      ? submission.applicationPackages
      : null;
  const packagesReadable =
    Array.isArray(packages) &&
    packages.every((pkg) => isNonEmptyString(pkg?.fileName));

  const uploaded = packagesReadable
    ? packages.filter(
        (pkg) =>
          pkg.fileName === packageName &&
          ACTIVE_PACKAGE_STATUSES.includes(pkg.fileStatus),
      )
    : [];
  // Confirms this really is the still-pending draft this run just uploaded
  // to: the exact file name must be listed and active exactly once, and the
  // submission's own status must be the documented value for an uploaded,
  // uncommitted package ('PendingCommit').
  const uploadOk =
    submission &&
    isNonEmptyString(submission.id) &&
    uploaded.length === 1 &&
    submission.status === 'PendingCommit';
  if (
    !submission ||
    submission.id !== submissionId ||
    !packagesReadable ||
    !uploadOk
  ) {
    return failClosed(
      `Could not verify Submission ${submissionId}'s package list, or could not find this run's upload (${packageName}) active in it. ` +
        'Refusing to assume no legacy package is present.',
    );
  }

  // A package pending deletion is already superseded; only an active entry
  // under a different extension than the current upload still blocks.
  const packageExtension = path.extname(packageName).toLowerCase();
  const legacy = packages.filter(
    (pkg) =>
      pkg.fileStatus !== 'PendingDelete' &&
      path.extname(String(pkg.fileName || '')).toLowerCase() !==
        packageExtension,
  );
  if (legacy.length === 0) {
    log?.info(
      `Submission ${submissionId}: no legacy package alongside ${packageName}.`,
    );
    return { outcome: 'clean', submissionId };
  }

  if (!commitMode) {
    const legacyNames = legacy.map((pkg) => pkg.fileName).join(', ');
    log?.warning(
      `Submission ${submissionId} lists a legacy package (${legacyNames}) alongside the new upload ${packageName}; a commit-mode run will try to auto-supersede it.`,
    );
    log?.summary(
      `### Legacy package warning\nSubmission ${submissionId} lists a legacy package (${legacyNames}) alongside the new upload ${packageName}; a commit-mode run will try to auto-supersede it.`,
    );
    return { outcome: 'warned', submissionId };
  }

  const parsedNewVersion = parsePaddedVersion(newVersion);
  const toDelete = [];
  const blocking = [];
  for (const pkg of legacy) {
    const pkgVersion = parsePaddedVersion(pkg.version);
    // Architecture must match too: a lower version for another architecture
    // (e.g. a historical arm64 build) is not superseded by this run's
    // single-architecture upload and must never be deleted on its account.
    const archMatches =
      isNonEmptyString(pkg.architecture) &&
      isNonEmptyString(architecture) &&
      pkg.architecture.toLowerCase() === architecture.toLowerCase();
    if (
      parsedNewVersion &&
      pkgVersion &&
      compareVersions(pkgVersion, parsedNewVersion) < 0 &&
      archMatches
    ) {
      toDelete.push({ ...pkg, fileStatus: 'PendingDelete' });
    } else {
      blocking.push({
        package: pkg,
        reason:
          `could not confirm the package (version '${pkg.version || ''}', architecture '${pkg.architecture || ''}') is a lower-version match ` +
          `for the new upload (version ${newVersion || ''}, architecture ${architecture || ''})`,
      });
    }
  }

  const deleted = [];
  if (toDelete.length > 0) {
    const markedNames = new Set(toDelete.map((pkg) => pkg.fileName));
    const packagesForUpdate = (submission.applicationPackages || []).map(
      (pkg) =>
        normalizePackage(
          markedNames.has(pkg.fileName)
            ? { ...pkg, fileStatus: 'PendingDelete' }
            : pkg,
        ),
    );
    let updateError = null;
    try {
      await client.updateSubmission(submissionId, {
        ...submission,
        applicationPackages: packagesForUpdate,
      });
    } catch (error) {
      updateError = error;
    }
    if (updateError) {
      for (const pkg of toDelete) {
        blocking.push({
          package: pkg,
          reason: `the Submission API update failed (${updateError.message}) while marking it PendingDelete`,
        });
      }
    } else {
      // Verify it actually took: re-read the SAME submission and confirm none
      // of the targeted packages are still active, instead of trusting the
      // update call alone.
      let verify = null;
      try {
        verify = await client.getSubmission(submissionId);
      } catch {
        // Unreadable: treated as "could not verify" below.
      }
      const verifyPackages =
        verify &&
        verify.id === submissionId &&
        Array.isArray(verify.applicationPackages)
          ? verify.applicationPackages
          : null;
      for (const pkg of toDelete) {
        const stillActive =
          verifyPackages === null ||
          verifyPackages.some(
            (entry) =>
              entry.fileName === pkg.fileName &&
              entry.fileStatus !== 'PendingDelete',
          );
        if (stillActive) {
          blocking.push({
            package: pkg,
            reason:
              'still listed as active after the update call; the Store did not apply PendingDelete',
          });
        } else {
          deleted.push(pkg);
        }
      }
    }
  }

  if (deleted.length > 0) {
    const deletedNames = deleted.map((pkg) => pkg.fileName).join(', ');
    log?.summary(
      `Marked legacy package(s) PendingDelete in Submission ${submissionId}: ${deletedNames}`,
    );
  }

  if (blocking.length > 0) {
    const details = blocking
      .map((entry) => `${entry.package.fileName} (${entry.reason})`)
      .join('; ');
    const message =
      `Submission ${submissionId} still lists a legacy package alongside the new upload that could not be auto-superseded: ${details}. ` +
      'Do not re-run this workflow to fix it: the upload step deletes the pending draft and reseeds a new one from the last published submission on every run, discarding any manual edit. ' +
      `Fix it in Partner Center instead: open the pending submission for product ${client.productId}, remove the stale package, and submit it there.`;
    log?.error(message);
    log?.summary(`### Legacy package blocked commit\n${message}`);
    throw new StoreError(message);
  }

  return {
    outcome: 'superseded',
    submissionId,
    deleted: deleted.map((pkg) => pkg.fileName),
  };
}

// ---------------------------------------------------------------------------
// Commit and status.

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Polls the pinned submission's status endpoint until it leaves the pending
 * states or the deadline passes. Throws when the deadline passes first.
 */
async function waitForCommitStatus({
  client,
  submissionId,
  timeoutSeconds = 900,
  intervalSeconds = 10,
  now = Date.now,
  sleep = defaultSleep,
} = {}) {
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
    throw new StoreError(
      `A positive poll timeout is required, got '${timeoutSeconds}'.`,
    );
  }
  const deadline = now() + timeoutSeconds * 1000;
  let lastStatus = null;
  let lastError = null;
  for (;;) {
    let response = null;
    try {
      response = await client.getSubmissionStatus(submissionId);
    } catch (error) {
      lastError = error;
    }
    const status =
      response && isNonEmptyString(response.status) ? response.status : null;
    if (status) lastStatus = status;
    if (status && !PENDING_COMMIT_STATUSES.includes(status)) return status;

    const remaining = deadline - now();
    if (remaining <= 0) {
      if (lastStatus) {
        throw new StoreError(
          `Submission ${submissionId} was still '${lastStatus}' ${timeoutSeconds} seconds after commit was initiated; re-check status in Partner Center.`,
        );
      }
      throw new StoreError(
        `Could not read Submission ${submissionId}'s status within ${timeoutSeconds} seconds${lastError ? ` (last error: ${lastError.message})` : ''}.`,
      );
    }
    await sleep(Math.min(intervalSeconds * 1000, remaining));
  }
}

/**
 * Rejects failure, cancelled and unknown terminal statuses; returns the
 * accepted one.
 */
function evaluateCommitStatus(status, submissionId) {
  if (!isNonEmptyString(status)) {
    throw new StoreError(
      `Could not verify Submission ${submissionId}'s status after commit.`,
    );
  }
  if (status.endsWith('Failed') || REJECTED_COMMIT_STATUSES.includes(status)) {
    throw new StoreError(
      `Store submission ${submissionId} reported failure status '${status}' after commit.`,
    );
  }
  if (!ACCEPTED_COMMIT_STATUSES.includes(status)) {
    throw new StoreError(
      `Store submission ${submissionId} reported unrecognized status '${status}' after commit; add it to the known-good list in scripts/store-submission.js if it is actually a success.`,
    );
  }
  return status;
}

/**
 * Commits the pinned submission and waits for a verified handoff.
 */
async function commitSubmission({
  client,
  submissionId,
  timeoutSeconds = 900,
  intervalSeconds = 10,
  now,
  sleep,
  log,
} = {}) {
  if (!isNonEmptyString(submissionId))
    throw new StoreError('--submission-id is required.');
  const response = await client.commitSubmission(submissionId);
  log?.info(
    `Commit started for Submission ${submissionId} (status '${response?.status || '<not reported>'}').`,
  );
  const status = await waitForCommitStatus({
    client,
    submissionId,
    timeoutSeconds,
    intervalSeconds,
    now,
    sleep,
  });
  const accepted = evaluateCommitStatus(status, submissionId);
  log?.summary(`Submission ${submissionId} status after commit: ${accepted}`);
  return accepted;
}

/**
 * Reads the pinned submission's status for the final, informational step.
 */
async function readSubmissionStatus({ client, submissionId, log } = {}) {
  if (!isNonEmptyString(submissionId))
    throw new StoreError('--submission-id is required.');
  const response = await client.getSubmissionStatus(submissionId);
  const status = response?.status || '<missing>';
  const errors = Array.isArray(response?.statusDetails?.errors)
    ? response.statusDetails.errors
    : [];
  log?.summary(
    `### Store submission status\nSubmission ${submissionId}: ${status}`,
  );
  if (errors.length > 0) {
    log?.summary(
      `Errors reported for Submission ${submissionId}:\n${errors
        .map(
          (error) =>
            `- ${error.code || 'error'}${error.details ? `: ${error.details}` : ''}`,
        )
        .join('\n')}`,
    );
  }
  return { status, errors };
}

// ---------------------------------------------------------------------------
// CLI.

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = {};
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (!arg.startsWith('--'))
      throw new StoreError(`Unexpected argument '${arg}'.`);
    const key = arg.slice(2);
    const value = rest[i + 1];
    if (value === undefined || value.startsWith('--'))
      throw new StoreError(`Option --${key} needs a value.`);
    options[key] = value;
    i++;
  }
  return { command, options };
}

function createLogger({
  summaryPath,
  write = (line) => process.stdout.write(`${line}\n`),
  appendFile = fs.appendFileSync,
} = {}) {
  const summary = (markdown) => {
    write(markdown);
    if (summaryPath) appendFile(summaryPath, `${markdown}\n`);
  };
  return {
    info: (message) => write(message),
    warning: (message) => write(`::warning::${message}`),
    error: (message) => write(`::error::${message}`),
    summary,
  };
}

function writeOutput(env, name, value, appendFile = fs.appendFileSync) {
  if (!env.GITHUB_OUTPUT) return false;
  appendFile(env.GITHUB_OUTPUT, `${name}=${value}\n`);
  return true;
}

async function main(
  argv = process.argv.slice(2),
  env = process.env,
  deps = {},
) {
  const fetchImpl = deps.fetchImpl || fetch;
  const log =
    deps.log || createLogger({ summaryPath: env.GITHUB_STEP_SUMMARY });
  const output = (name, value) =>
    writeOutput(env, name, value, deps.appendFile || fs.appendFileSync);

  try {
    const { command, options } = parseArgs(argv);
    if (!['upload', 'check-legacy', 'commit', 'status'].includes(command)) {
      throw new StoreError(
        `Unknown command '${command || ''}'. Use upload, check-legacy, commit or status.`,
      );
    }
    if (!isNonEmptyString(env.MSSTORE_PRODUCT_ID))
      throw new StoreError('MSSTORE_PRODUCT_ID must be set.');

    const accessToken = await fetchAccessToken({
      tenantId: env.MSSTORE_TENANT_ID,
      clientId: env.MSSTORE_CLIENT_ID,
      clientSecret: env.MSSTORE_CLIENT_SECRET,
      fetchImpl,
    });
    const client = new SubmissionClient({
      accessToken,
      productId: env.MSSTORE_PRODUCT_ID,
      fetchImpl,
    });

    if (command === 'upload') {
      const result = await uploadPackage({
        client,
        packagePath: options.package,
        fetchImpl,
        log,
      });
      output('submission_id', result.submissionId);
      output('package_name', result.packageName);
      return 0;
    }
    if (command === 'check-legacy') {
      await checkLegacyPackage({
        client,
        submissionId: options['submission-id'],
        packageName: options.package
          ? path.basename(options.package)
          : options['package-name'],
        newVersion: options['new-version'],
        architecture: options.architecture,
        mode: options.mode,
        log,
      });
      return 0;
    }
    if (command === 'commit') {
      const timeout = options['timeout-seconds']
        ? Number(options['timeout-seconds'])
        : undefined;
      await commitSubmission({
        client,
        submissionId: options['submission-id'],
        timeoutSeconds: timeout,
        log,
      });
      return 0;
    }
    await readSubmissionStatus({
      client,
      submissionId: options['submission-id'],
      log,
    });
    return 0;
  } catch (error) {
    log.error(
      error instanceof StoreError
        ? error.message
        : `Unexpected error: ${error.stack || error.message}`,
    );
    return 1;
  }
}

if (require.main === module) {
  main().then((code) => {
    process.exitCode = code;
  });
}

module.exports = {
  StoreError,
  SubmissionClient,
  ACCEPTED_COMMIT_STATUSES,
  PENDING_COMMIT_STATUSES,
  REJECTED_COMMIT_STATUSES,
  checkLegacyPackage,
  commitSubmission,
  compareVersions,
  createLogger,
  createZip,
  crc32,
  describeHttpFailure,
  evaluateCommitStatus,
  fetchAccessToken,
  main,
  parseArgs,
  parsePaddedVersion,
  pendingImageLabels,
  readSubmissionStatus,
  stagePackage,
  uploadPackage,
  uploadToBlob,
  waitForCommitStatus,
  writeOutput,
};
