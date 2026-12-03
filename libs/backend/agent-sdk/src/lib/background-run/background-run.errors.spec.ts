import {
  BACKGROUND_RUN_ERROR_NAME,
  BackgroundRunError,
  isBackgroundRunError,
  type BackgroundRunErrorCause,
  type BackgroundRunErrorMetadata,
} from './background-run.errors';

const messages: Record<BackgroundRunErrorCause, string> = {
  auth: 'Background run authentication is unavailable.',
  quota: 'Background run provider quota is unavailable.',
  'not-installed': 'The background runtime is not installed.',
  'unsupported-on-host': 'The background runtime is unavailable on this host.',
  'deferred-provider': 'The provider is deferred for background runs.',
  'role-exception': 'The provider does not support this background role.',
  'phase-not-shipped': 'This background role is not available yet.',
  'model-unavailable': 'The requested background model is unavailable.',
  timeout: 'The background run timed out.',
  cancelled: 'The background run was cancelled.',
  'bad-output': 'The background run returned invalid output.',
  unreachable: 'The background run could not reach or stop its runtime.',
};

describe('BackgroundRunError', () => {
  it('matches errors by name, including errors from another implementation', () => {
    expect(BACKGROUND_RUN_ERROR_NAME).toBe('BackgroundRunError');
    const sameName = new Error();
    sameName.name = BACKGROUND_RUN_ERROR_NAME;

    expect(isBackgroundRunError(sameName)).toBe(true);
    expect(isBackgroundRunError(new Error())).toBe(false);
    expect(isBackgroundRunError({ name: BACKGROUND_RUN_ERROR_NAME })).toBe(false);
  });

  it.each(Object.keys(messages) as BackgroundRunErrorCause[])(
    'uses a fixed message and copies only safe metadata for %s',
    (cause) => {
      const safeMetadata = {
        providerId: 'openai-codex',
        jobId: 'job-1',
        retryAfterMs: 200,
        stage: 'start',
        code: 'signed-out',
      } satisfies BackgroundRunErrorMetadata;
      const extraMetadata = {
        ...safeMetadata,
        bearer: 'Bearer example-bearer',
        token: 'example-token',
        providerError: new Error('example provider error text'),
      };

      const error = new BackgroundRunError(cause, extraMetadata);

      expect(error.name).toBe(BACKGROUND_RUN_ERROR_NAME);
      expect(isBackgroundRunError(error)).toBe(true);
      expect(error.message).toBe(messages[cause]);
      expect({ ...error }).toEqual({ ...safeMetadata, cause, name: BACKGROUND_RUN_ERROR_NAME });
      expect(error.stack).not.toContain(extraMetadata.bearer);
      expect(error.stack).not.toContain(extraMetadata.token);
      expect(error.stack).not.toContain(extraMetadata.providerError.message);
    },
  );
});
