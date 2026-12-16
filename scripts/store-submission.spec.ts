/**
 * Tests for scripts/store-submission.js - the Microsoft Store Submission API
 * helper used by the `store` job of .github/workflows/publish-electron.yml.
 *
 * Every HTTP call is mocked: the real Store (and Azure AD) is never touched.
 * The point of these tests is the pinning and fail-closed behavior - the
 * submission id is resolved once and every later call addresses it, a legacy
 * package is only deleted on a verified lower-version/same-architecture
 * match, and a commit is only reported as successful on an accepted status.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

interface LogLine {
  kind: 'info' | 'warning' | 'error' | 'summary';
  message: string;
}

interface FakeLogger {
  info: (message: string) => void;
  warning: (message: string) => void;
  error: (message: string) => void;
  summary: (message: string) => void;
}

// The helper is plain CommonJS JavaScript (so the workflow can run it with
// `node` alone, without a TypeScript toolchain); its exports are untyped here.
const store = require('./store-submission.js');

function collectLogger(): { log: FakeLogger; lines: LogLine[] } {
  const lines: LogLine[] = [];
  return {
    lines,
    log: {
      info: (message: string) => lines.push({ kind: 'info', message }),
      warning: (message: string) => lines.push({ kind: 'warning', message }),
      error: (message: string) => lines.push({ kind: 'error', message }),
      summary: (message: string) => lines.push({ kind: 'summary', message }),
    },
  };
}

function httpResponse(body: unknown, status = 200): unknown {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  };
}

describe('fetchAccessToken', () => {
  it('posts the client-credentials grant and returns the token', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValue(httpResponse({ access_token: 'token-123' }));

    await expect(
      store.fetchAccessToken({
        tenantId: 'tenant-1',
        clientId: 'client-1',
        clientSecret: 'secret-1',
        fetchImpl,
      }),
    ).resolves.toBe('token-123');

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(
      'https://login.microsoftonline.com/tenant-1/oauth2/v2.0/token',
    );
    expect(init.method).toBe('POST');
    const body = new URLSearchParams(init.body);
    expect(body.get('grant_type')).toBe('client_credentials');
    expect(body.get('client_id')).toBe('client-1');
    expect(body.get('client_secret')).toBe('secret-1');
    expect(body.get('scope')).toBe(
      'https://manage.devcenter.microsoft.com/.default',
    );
  });

  it('fails with the Azure AD error code but never echoes the response body', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(
      httpResponse(
        {
          error: 'invalid_client',
          error_description: 'AADSTS7000215: invalid client secret secret-1',
        },
        401,
      ),
    );

    await expect(
      store.fetchAccessToken({
        tenantId: 't',
        clientId: 'c',
        clientSecret: 'secret-1',
        fetchImpl,
      }),
    ).rejects.toThrow(/invalid_client/);
    await expect(
      store.fetchAccessToken({
        tenantId: 't',
        clientId: 'c',
        clientSecret: 'secret-1',
        fetchImpl,
      }),
    ).rejects.not.toThrow(/AADSTS|secret-1/);
  });

  it('refuses to run without all three credentials', async () => {
    const fetchImpl = jest.fn();
    await expect(
      store.fetchAccessToken({ tenantId: 't', clientId: 'c', fetchImpl }),
    ).rejects.toThrow(
      /MSSTORE_TENANT_ID, MSSTORE_CLIENT_ID and MSSTORE_CLIENT_SECRET/,
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('SubmissionClient', () => {
  it('addresses submission-scoped calls by the pinned id', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValue(httpResponse({ id: 'sub-1' }));
    const client = new store.SubmissionClient({
      accessToken: 'token',
      productId: '9N80K3HFX0JT',
      fetchImpl,
    });

    await client.getSubmissionStatus('sub-1');
    await client.commitSubmission('sub-1');

    expect(fetchImpl.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      'https://manage.devcenter.microsoft.com/v1.0/my/applications/9N80K3HFX0JT/submissions/sub-1/status',
      'https://manage.devcenter.microsoft.com/v1.0/my/applications/9N80K3HFX0JT/submissions/sub-1/commit',
    ]);
  });

  it('refuses a submission-scoped call without a submission id', () => {
    const client = new store.SubmissionClient({
      accessToken: 'token',
      productId: 'p',
      fetchImpl: jest.fn(),
    });
    expect(() => client.getSubmission('')).toThrow(/submission id is required/);
  });

  it('reports an API error with its path and Store message but not the token', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValue(
        httpResponse(
          { code: 'NotFound', message: 'Submission not found' },
          404,
        ),
      );
    const client = new store.SubmissionClient({
      accessToken: 'bearer-token',
      productId: 'p',
      fetchImpl,
    });

    await expect(client.getSubmission('sub-9')).rejects.toThrow(
      /GET .*submissions\/sub-9 failed with HTTP 404 \(NotFound: Submission not found\)/,
    );
    await expect(client.getSubmission('sub-9')).rejects.not.toThrow(
      /bearer-token/,
    );
  });
});

describe('createZip', () => {
  function readSingleEntry(buffer: Buffer): {
    name: string;
    data: Buffer;
    crc: number;
  } {
    const eocd = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    expect(eocd).toBeGreaterThanOrEqual(0);
    const centralOffset = buffer.readUInt32LE(eocd + 16);
    const nameLength = buffer.readUInt16LE(centralOffset + 28);
    const localOffset = buffer.readUInt32LE(centralOffset + 42);
    const size = buffer.readUInt32LE(centralOffset + 24);
    const name = buffer
      .subarray(centralOffset + 46, centralOffset + 46 + nameLength)
      .toString('utf8');
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    return {
      name,
      data: buffer.subarray(dataStart, dataStart + size),
      crc: buffer.readUInt32LE(centralOffset + 16),
    };
  }

  it('writes a readable archive with the package at the root', () => {
    const packageData = Buffer.from('pretend this is an appx');
    const zip = store.createZip([
      { name: 'Ptah-2.1.3-store.appx', data: packageData },
    ]);
    const entry = readSingleEntry(zip);

    expect(entry.name).toBe('Ptah-2.1.3-store.appx');
    expect(entry.data.equals(packageData)).toBe(true);
    expect(entry.crc).toBe(store.crc32(packageData));
  });

  it('normalizes Windows separators in entry names', () => {
    const zip = store.createZip([
      { name: 'folder\\file.msix', data: Buffer.from('x') },
    ]);
    expect(readSingleEntry(zip).name).toBe('folder/file.msix');
  });
});

describe('stagePackage', () => {
  it('marks a same-extension package PendingDelete and adds the new upload', () => {
    const submission = {
      id: 'sub-1',
      applicationPackages: [
        {
          fileName: 'Ptah-2.0.0-store.appx',
          fileStatus: 'Uploaded',
          version: '2.0.0.0',
        },
        {
          fileName: 'Ptah-1.0.0-other.msix',
          fileStatus: 'Uploaded',
          version: '1.0.0.0',
        },
      ],
    };

    const staged = store.stagePackage(submission, 'Ptah-2.1.3-store.appx');

    expect(staged.applicationPackages).toEqual([
      {
        fileName: 'Ptah-2.0.0-store.appx',
        fileStatus: 'PendingDelete',
        version: '2.0.0.0',
        minimumDirectXVersion: 'None',
        minimumSystemRam: 'None',
      },
      {
        fileName: 'Ptah-1.0.0-other.msix',
        fileStatus: 'Uploaded',
        version: '1.0.0.0',
        minimumDirectXVersion: 'None',
        minimumSystemRam: 'None',
      },
      {
        fileName: 'Ptah-2.1.3-store.appx',
        fileStatus: 'PendingUpload',
        minimumDirectXVersion: 'None',
        minimumSystemRam: 'None',
      },
    ]);
    // The caller's object is not mutated.
    expect(submission.applicationPackages[0].fileStatus).toBe('Uploaded');
  });

  it('drops a same-extension package that was never uploaded', () => {
    const staged = store.stagePackage(
      {
        applicationPackages: [
          { fileName: 'Ptah-2.1.3-store.appx', fileStatus: 'PendingUpload' },
        ],
      },
      'Ptah-2.1.3-store.appx',
    );
    expect(staged.applicationPackages).toHaveLength(1);
    expect(staged.applicationPackages[0].fileStatus).toBe('PendingUpload');
  });
});

describe('pendingImageLabels', () => {
  it('lists only images pending upload', () => {
    const labels = store.pendingImageLabels({
      listings: {
        'en-us': {
          baseListing: {
            images: [
              {
                fileName: 'done.png',
                fileStatus: 'Uploaded',
                imageType: 'Screenshot',
              },
              {
                fileName: 'https://example/pending.png',
                fileStatus: 'PendingUpload',
                imageType: 'Screenshot',
              },
            ],
          },
        },
      },
    });
    expect(labels).toEqual(['en-us:Screenshot']);
  });
});

describe('uploadToBlob', () => {
  it('PUTs the zip as a block blob and keeps the SAS signature intact', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(httpResponse(undefined, 201));
    await store.uploadToBlob(
      'https://blob.example/c?sv=1&sig=a+b',
      Buffer.from('zip'),
      fetchImpl,
    );

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://blob.example/c?sv=1&sig=a%2Bb');
    expect(init.method).toBe('PUT');
    expect(init.headers['x-ms-blob-type']).toBe('BlockBlob');
  });

  it('refuses an upload without a signed URL', async () => {
    const fetchImpl = jest.fn();
    await expect(
      store.uploadToBlob('', Buffer.from('zip'), fetchImpl),
    ).rejects.toThrow(/no fileUploadUrl/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('never includes the signed URL in an upload error', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(httpResponse(undefined, 403));
    await expect(
      store.uploadToBlob(
        'https://blob.example/c?sig=SUPER-SECRET',
        Buffer.from('zip'),
        fetchImpl,
      ),
    ).rejects.toThrow(/Package upload failed with HTTP 403/);
    await expect(
      store.uploadToBlob(
        'https://blob.example/c?sig=SUPER-SECRET',
        Buffer.from('zip'),
        fetchImpl,
      ),
    ).rejects.not.toThrow(/SUPER-SECRET/);
  });
});

describe('uploadPackage', () => {
  function createUploadClient(overrides: Record<string, unknown> = {}) {
    return {
      productId: '9N80K3HFX0JT',
      getApplication: jest.fn().mockResolvedValue({
        pendingApplicationSubmission: { id: 'draft-old' },
        lastPublishedApplicationSubmission: { id: 'published-1' },
      }),
      deleteSubmission: jest.fn().mockResolvedValue(null),
      createSubmission: jest.fn().mockResolvedValue({ id: 'sub-1' }),
      getSubmission: jest.fn().mockResolvedValue({
        id: 'sub-1',
        status: 'PendingCommit',
        fileUploadUrl: 'https://blob.example/upload?sig=abc',
        applicationPackages: [
          {
            fileName: 'Ptah-2.0.0-store.appx',
            fileStatus: 'Uploaded',
            version: '2.0.0.0',
          },
        ],
      }),
      updateSubmission: jest
        .fn()
        .mockImplementation((id: string, submission: unknown) =>
          Promise.resolve({ ...(submission as object), id }),
        ),
      ...overrides,
    };
  }

  it('resolves the draft once, stages the package and uploads it without committing', async () => {
    const client = createUploadClient();
    const fetchImpl = jest.fn().mockResolvedValue(httpResponse(undefined, 201));
    const { log, lines } = collectLogger();

    const result = await store.uploadPackage({
      client,
      packagePath: path.join('store-pkg', 'Ptah-2.1.3-store.appx'),
      fetchImpl,
      readFile: () => Buffer.from('package bytes'),
      log,
    });

    expect(result).toEqual({
      submissionId: 'sub-1',
      packageName: 'Ptah-2.1.3-store.appx',
    });
    expect(client.deleteSubmission).toHaveBeenCalledWith('draft-old');
    expect(client.createSubmission).toHaveBeenCalledTimes(1);
    const [, putBody] = client.updateSubmission.mock.calls[0];
    expect(
      putBody.applicationPackages.map(
        (pkg: { fileStatus: string }) => pkg.fileStatus,
      ),
    ).toEqual(['PendingDelete', 'PendingUpload']);
    expect(client.updateSubmission).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(
      lines.some((line: LogLine) => line.message.includes('not committed')),
    ).toBe(true);
  });

  it('refuses when the product has no published submission (first submission is manual)', async () => {
    const client = createUploadClient({
      getApplication: jest
        .fn()
        .mockResolvedValue({ pendingApplicationSubmission: null }),
    });

    await expect(
      store.uploadPackage({
        client,
        packagePath: 'p.appx',
        fetchImpl: jest.fn(),
        readFile: () => Buffer.from('x'),
      }),
    ).rejects.toThrow(/first Store submission manually/);
    expect(client.createSubmission).not.toHaveBeenCalled();
  });

  it('refuses to stage when the draft is not PendingCommit', async () => {
    const client = createUploadClient({
      getSubmission: jest.fn().mockResolvedValue({
        id: 'sub-1',
        status: 'CommitStarted',
        applicationPackages: [],
      }),
    });

    await expect(
      store.uploadPackage({
        client,
        packagePath: 'p.appx',
        fetchImpl: jest.fn(),
        readFile: () => Buffer.from('x'),
      }),
    ).rejects.toThrow(/expected 'PendingCommit'/);
    expect(client.updateSubmission).not.toHaveBeenCalled();
  });

  it('refuses when the draft references images pending upload', async () => {
    const client = createUploadClient({
      getSubmission: jest.fn().mockResolvedValue({
        id: 'sub-1',
        status: 'PendingCommit',
        fileUploadUrl: 'https://blob.example/upload',
        applicationPackages: [],
        listings: {
          'en-us': {
            baseListing: {
              images: [
                { fileStatus: 'PendingUpload', imageType: 'Screenshot' },
              ],
            },
          },
        },
      }),
    });

    await expect(
      store.uploadPackage({
        client,
        packagePath: 'p.appx',
        fetchImpl: jest.fn(),
        readFile: () => Buffer.from('x'),
      }),
    ).rejects.toThrow(/image\(s\) pending upload/);
  });
});

describe('parsePaddedVersion / compareVersions', () => {
  it('pads 3-segment versions and rejects ambiguous values', () => {
    expect(store.parsePaddedVersion('2.1')).toBeNull();
    expect(store.parsePaddedVersion('2')).toBeNull();
    expect(store.parsePaddedVersion('2.1.3')).toEqual([2, 1, 3, 0]);
    expect(store.parsePaddedVersion('2.1.3.4')).toEqual([2, 1, 3, 4]);
    expect(store.parsePaddedVersion('2.1.3\n')).toBeNull();
    expect(store.parsePaddedVersion('')).toBeNull();
    expect(store.parsePaddedVersion(undefined)).toBeNull();
  });

  it('compares padded versions numerically', () => {
    expect(store.compareVersions([2, 1, 3, 0], [2, 10, 0, 0])).toBeLessThan(0);
    expect(store.compareVersions([2, 1, 3, 0], [2, 1, 3, 0])).toBe(0);
  });
});

describe('checkLegacyPackage', () => {
  const UPLOAD = 'Ptah-2.1.3-store.appx';

  function activeSubmission(packages: unknown[] | null) {
    return {
      id: 'sub-1',
      status: 'PendingCommit',
      applicationPackages: packages,
    };
  }

  function baseArgs(overrides: Record<string, unknown> = {}) {
    const { log } = collectLogger();
    return {
      submissionId: 'sub-1',
      packageName: UPLOAD,
      newVersion: '2.1.3',
      architecture: 'x64',
      mode: 'commit',
      log,
      ...overrides,
    };
  }

  it('passes when the pinned submission has no legacy package', async () => {
    const client = {
      productId: 'p',
      getSubmission: jest
        .fn()
        .mockResolvedValue(
          activeSubmission([{ fileName: UPLOAD, fileStatus: 'Uploaded' }]),
        ),
    };
    await expect(
      store.checkLegacyPackage({ client, ...baseArgs() }),
    ).resolves.toMatchObject({ outcome: 'clean' });
    expect(client.getSubmission).toHaveBeenCalledWith('sub-1');
  });

  it('fails closed in commit mode when the package list is unreadable', async () => {
    const client = {
      productId: 'p',
      getSubmission: jest.fn().mockResolvedValue(activeSubmission(null)),
    };
    await expect(
      store.checkLegacyPackage({ client, ...baseArgs() }),
    ).rejects.toThrow(/Refusing to assume no legacy package/);
  });

  it('only warns in no-commit mode when the package list is unreadable', async () => {
    const client = {
      productId: 'p',
      getSubmission: jest.fn().mockResolvedValue(activeSubmission(null)),
    };
    await expect(
      store.checkLegacyPackage({ client, ...baseArgs({ mode: 'no-commit' }) }),
    ).resolves.toMatchObject({
      outcome: 'warned',
    });
  });

  it('fails closed when this run\u2019s upload is not active', async () => {
    const client = {
      productId: 'p',
      getSubmission: jest
        .fn()
        .mockResolvedValue(
          activeSubmission([{ fileName: UPLOAD, fileStatus: 'PendingDelete' }]),
        ),
    };
    await expect(
      store.checkLegacyPackage({ client, ...baseArgs() }),
    ).rejects.toThrow(/could not find this run's upload/);
  });

  it('only warns about a legacy package in no-commit mode and never mutates it', async () => {
    const client = {
      productId: 'p',
      getSubmission: jest.fn().mockResolvedValue(
        activeSubmission([
          { fileName: UPLOAD, fileStatus: 'Uploaded' },
          { fileName: 'old.msix', fileStatus: 'Uploaded' },
        ]),
      ),
      updateSubmission: jest.fn(),
    };
    await expect(
      store.checkLegacyPackage({ client, ...baseArgs({ mode: 'no-commit' }) }),
    ).resolves.toMatchObject({
      outcome: 'warned',
    });
    expect(client.updateSubmission).not.toHaveBeenCalled();
  });

  it('marks a lower-version same-architecture legacy package PendingDelete and verifies it', async () => {
    const legacy = {
      fileName: 'old.msix',
      fileStatus: 'Uploaded',
      version: '2.0.0.0',
      architecture: 'x64',
    };
    const client = {
      productId: 'p',
      getSubmission: jest
        .fn()
        .mockResolvedValueOnce(
          activeSubmission([
            { fileName: UPLOAD, fileStatus: 'Uploaded' },
            legacy,
          ]),
        )
        .mockResolvedValueOnce(
          activeSubmission([
            { fileName: UPLOAD, fileStatus: 'Uploaded' },
            { ...legacy, fileStatus: 'PendingDelete' },
          ]),
        ),
      updateSubmission: jest
        .fn()
        .mockImplementation((id: string, submission: unknown) =>
          Promise.resolve(submission),
        ),
    };

    const result = await store.checkLegacyPackage({ client, ...baseArgs() });

    expect(result).toMatchObject({
      outcome: 'superseded',
      deleted: ['old.msix'],
    });
    expect(client.updateSubmission).toHaveBeenCalledTimes(1);
    expect(client.updateSubmission.mock.calls[0][0]).toBe('sub-1');
    // The re-read is pinned to the same submission id.
    expect(
      client.getSubmission.mock.calls.map((call: unknown[]) => call[0]),
    ).toEqual(['sub-1', 'sub-1']);
  });

  it('blocks a legacy package of a different architecture', async () => {
    const legacy = {
      fileName: 'old.msix',
      fileStatus: 'Uploaded',
      version: '1.0.0.0',
      architecture: 'ARM64',
    };
    const client = {
      productId: 'p',
      getSubmission: jest
        .fn()
        .mockResolvedValue(
          activeSubmission([
            { fileName: UPLOAD, fileStatus: 'Uploaded' },
            legacy,
          ]),
        ),
      updateSubmission: jest.fn(),
    };

    await expect(
      store.checkLegacyPackage({ client, ...baseArgs() }),
    ).rejects.toThrow(/could not confirm the package/);
    expect(client.updateSubmission).not.toHaveBeenCalled();
  });

  it('blocks when the Store did not apply PendingDelete', async () => {
    const legacy = {
      fileName: 'old.msix',
      fileStatus: 'Uploaded',
      version: '1.0.0.0',
      architecture: 'x64',
    };
    const client = {
      productId: 'p',
      getSubmission: jest
        .fn()
        .mockResolvedValueOnce(
          activeSubmission([
            { fileName: UPLOAD, fileStatus: 'Uploaded' },
            legacy,
          ]),
        )
        .mockResolvedValueOnce(
          activeSubmission([
            { fileName: UPLOAD, fileStatus: 'Uploaded' },
            legacy,
          ]),
        ),
      updateSubmission: jest
        .fn()
        .mockImplementation((id: string, submission: unknown) =>
          Promise.resolve(submission),
        ),
    };

    await expect(
      store.checkLegacyPackage({ client, ...baseArgs() }),
    ).rejects.toThrow(/still listed as active/);
  });

  it('blocks when the update call itself fails', async () => {
    const legacy = {
      fileName: 'old.msix',
      fileStatus: 'Uploaded',
      version: '1.0.0.0',
      architecture: 'x64',
    };
    const client = {
      productId: 'p',
      getSubmission: jest
        .fn()
        .mockResolvedValue(
          activeSubmission([
            { fileName: UPLOAD, fileStatus: 'Uploaded' },
            legacy,
          ]),
        ),
      updateSubmission: jest.fn().mockRejectedValue(new Error('HTTP 409')),
    };

    await expect(
      store.checkLegacyPackage({ client, ...baseArgs() }),
    ).rejects.toThrow(/HTTP 409/);
  });
});

describe('commit', () => {
  it('polls the pinned status endpoint until a non-pending status', async () => {
    let clock = 0;
    const client = {
      getSubmissionStatus: jest
        .fn()
        .mockResolvedValueOnce({ status: 'CommitStarted' })
        .mockResolvedValueOnce({ status: 'PreProcessing' }),
    };
    await expect(
      store.waitForCommitStatus({
        client,
        submissionId: 'sub-1',
        timeoutSeconds: 60,
        intervalSeconds: 10,
        now: () => clock,
        sleep: async (ms: number) => {
          clock += ms;
        },
      }),
    ).resolves.toBe('PreProcessing');
    expect(
      client.getSubmissionStatus.mock.calls.map((call: unknown[]) => call[0]),
    ).toEqual(['sub-1', 'sub-1']);
  });

  it('rejects an invalid poll timeout instead of looping forever', async () => {
    const client = { getSubmissionStatus: jest.fn() };
    await expect(
      store.waitForCommitStatus({
        client,
        submissionId: 'sub-1',
        timeoutSeconds: Number.NaN,
        now: () => 0,
        sleep: () => Promise.resolve(),
      }),
    ).rejects.toThrow(/positive poll timeout/);
    expect(client.getSubmissionStatus).not.toHaveBeenCalled();
  });

  it('fails on a timeout while still pending', async () => {
    let clock = 0;
    const client = {
      getSubmissionStatus: jest
        .fn()
        .mockResolvedValue({ status: 'CommitStarted' }),
    };
    await expect(
      store.waitForCommitStatus({
        client,
        submissionId: 'sub-1',
        timeoutSeconds: 30,
        intervalSeconds: 10,
        now: () => clock,
        sleep: async (ms: number) => {
          clock += ms;
        },
      }),
    ).rejects.toThrow(/still 'CommitStarted'/);
  });

  it('fails when the status cannot be read before the deadline', async () => {
    let clock = 0;
    const client = {
      getSubmissionStatus: jest.fn().mockRejectedValue(new Error('HTTP 500')),
    };
    await expect(
      store.waitForCommitStatus({
        client,
        submissionId: 'sub-1',
        timeoutSeconds: 10,
        intervalSeconds: 10,
        now: () => clock,
        sleep: async (ms: number) => {
          clock += ms;
        },
      }),
    ).rejects.toThrow(/Could not read Submission sub-1's status/);
  });

  it('evaluates terminal statuses fail-closed', () => {
    expect(store.evaluateCommitStatus('Certification', 'sub-1')).toBe(
      'Certification',
    );
    expect(() => store.evaluateCommitStatus('CommitFailed', 'sub-1')).toThrow(
      /failure status/,
    );
    expect(() =>
      store.evaluateCommitStatus('PreProcessingFailed', 'sub-1'),
    ).toThrow(/failure status/);
    expect(() => store.evaluateCommitStatus('Canceled', 'sub-1')).toThrow(
      /failure status/,
    );
    expect(() => store.evaluateCommitStatus('SomethingNew', 'sub-1')).toThrow(
      /unrecognized status/,
    );
    expect(() => store.evaluateCommitStatus('', 'sub-1')).toThrow(
      /Could not verify/,
    );
  });

  it('commits the pinned submission and reports the accepted status', async () => {
    let clock = 0;
    const client = {
      commitSubmission: jest
        .fn()
        .mockResolvedValue({ status: 'CommitStarted' }),
      getSubmissionStatus: jest
        .fn()
        .mockResolvedValue({ status: 'PendingPublication' }),
    };
    const { log, lines } = collectLogger();

    await expect(
      store.commitSubmission({
        client,
        submissionId: 'sub-1',
        timeoutSeconds: 60,
        now: () => clock,
        sleep: async (ms: number) => {
          clock += ms;
        },
        log,
      }),
    ).resolves.toBe('PendingPublication');
    expect(client.commitSubmission).toHaveBeenCalledWith('sub-1');
    expect(
      lines.some((line: LogLine) =>
        line.message.includes('status after commit: PendingPublication'),
      ),
    ).toBe(true);
  });
});

describe('readSubmissionStatus', () => {
  it('summarizes the pinned status and its errors', async () => {
    const client = {
      getSubmissionStatus: jest.fn().mockResolvedValue({
        status: 'CertificationFailed',
        statusDetails: { errors: [{ code: 'Bad', details: 'nope' }] },
      }),
    };
    const { log, lines } = collectLogger();

    await expect(
      store.readSubmissionStatus({ client, submissionId: 'sub-1', log }),
    ).resolves.toMatchObject({
      status: 'CertificationFailed',
    });
    expect(client.getSubmissionStatus).toHaveBeenCalledWith('sub-1');
    expect(
      lines.some((line: LogLine) => line.message.includes('Bad: nope')),
    ).toBe(true);
  });
});

describe('parseArgs / writeOutput', () => {
  it('parses options and rejects a missing value', () => {
    expect(store.parseArgs(['commit', '--submission-id', 'sub-1'])).toEqual({
      command: 'commit',
      options: { 'submission-id': 'sub-1' },
    });
    expect(() => store.parseArgs(['commit', '--submission-id'])).toThrow(
      /needs a value/,
    );
  });

  it('appends to GITHUB_OUTPUT when set', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-submission-'));
    const output = path.join(dir, 'output.txt');
    try {
      expect(
        store.writeOutput({ GITHUB_OUTPUT: output }, 'submission_id', 'sub-1'),
      ).toBe(true);
      expect(store.writeOutput({}, 'submission_id', 'sub-1')).toBe(false);
      expect(fs.readFileSync(output, 'utf8')).toBe('submission_id=sub-1\n');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
