import { BackgroundRunOwner, type BackgroundRunRequest } from '@ptah-extension/agent-sdk';
import { runBackgroundOutputCorrection } from './background-json';

const prompt = 'Return a count.';
const schema = { type: 'object', properties: { count: { type: 'number' } } };
const decode: NonNullable<BackgroundRunRequest['decode']> = (value) => (
  typeof value === 'object' && value !== null && 'count' in value && typeof value.count === 'number'
    ? { ok: true, value: value.count }
    : { ok: false }
);
const jsonRequest = { prompt, outputSchema: schema, decode, maxCorrections: 1 } as const;

describe('background output correction', () => {
  const owners: BackgroundRunOwner[] = [];

  function openOwner(signal = new AbortController().signal, timeoutMs = 5_000): BackgroundRunOwner {
    const owner = new BackgroundRunOwner({ providerId: 'test-provider', maxToolEvents: 10, signal, timeoutMs });
    owners.push(owner);
    return owner;
  }

  afterEach(async () => {
    await Promise.all(owners.splice(0).map((owner) => owner.settle()));
    jest.useRealTimers();
  });

  it('appends a fixed schema instruction and decodes one enclosing fenced block', async () => {
    const text = '  ```json\r\n{"count":3}\r\n```  ';
    const submit = jest.fn(async () => text);
    const owner = openOwner();

    await expect(runBackgroundOutputCorrection(jsonRequest, owner, submit)).resolves.toEqual({ text, json: 3 });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith(
      `${prompt}\n\nReturn exactly one JSON object with no Markdown or commentary. Match this JSON schema:\n${JSON.stringify(schema)}`,
      owner.signal,
    );
  });

  it.each(['invalid JSON', '{"count":"invalid"}', '```json\n{}\n```\n```json\n{}\n```'])(
    'corrects invalid output once in the same session (%s)',
    async (invalid) => {
      const text = '{"count":5}';
      const submit = jest.fn().mockResolvedValueOnce(invalid).mockResolvedValueOnce(text);
      const owner = openOwner();

      await expect(runBackgroundOutputCorrection(jsonRequest, owner, submit)).resolves.toEqual({ text, json: 5 });
      expect(submit).toHaveBeenCalledTimes(2);
      expect(submit.mock.calls[1][0]).toContain(submit.mock.calls[0][0]);
      expect(submit.mock.calls[1][0]).not.toContain(invalid);
      expect(submit.mock.calls[1][1]).toBe(owner.signal);
    },
  );

  it.each([0, 1] as const)('fails safely after exhausting %i permitted corrections', async (maxCorrections) => {
    const providerText = 'invalid provider data containing a test credential';
    const submit = jest.fn(async () => providerText);
    const result = runBackgroundOutputCorrection({ ...jsonRequest, maxCorrections }, openOwner(), submit);

    await expect(result).rejects.toMatchObject({ cause: 'bad-output', stage: 'turn' });
    const error: unknown = await result.catch((failure: unknown) => failure);
    expect(String(error)).not.toContain(providerText);
    expect(JSON.stringify(error)).not.toContain(providerText);
    expect(submit).toHaveBeenCalledTimes(1 + maxCorrections);
  });

  it('corrects plain text over the 1 MiB UTF-8 limit and accepts exactly 1 MiB', async () => {
    const text = 'é'.repeat(512 * 1024);
    const submit = jest.fn().mockResolvedValueOnce(`${text}a`).mockResolvedValueOnce(text);
    const owner = openOwner();
    const validateText = (value: string) => ({ ok: Buffer.byteLength(value, 'utf8') <= 1024 * 1024 });

    await expect(runBackgroundOutputCorrection({
      prompt, validateText, maxCorrections: 1,
    }, owner, submit)).resolves.toEqual({ text });
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit).toHaveBeenNthCalledWith(1, prompt, owner.signal);
    expect(submit.mock.calls[1][0]).toContain('corrected plain-text answer');
    expect(submit.mock.calls[1][0]).not.toContain(text);
  });

  it('treats a throwing validator as a safe bad-output failure', async () => {
    const detail = 'private validator detail';
    const result = runBackgroundOutputCorrection({
      prompt,
      validateText: () => { throw new Error(detail); },
      maxCorrections: 0,
    }, openOwner(), async () => 'plain text');

    await expect(result).rejects.toMatchObject({ cause: 'bad-output' });
    const error: unknown = await result.catch((failure: unknown) => failure);
    expect(String(error)).not.toContain(detail);
    expect(JSON.stringify(error)).not.toContain(detail);
  });

  it('keeps provider error text out of failures and skips correction on a runtime failure', async () => {
    const detail = 'private provider error';
    const owner = openOwner();
    const submit = jest.fn(async () => {
      owner.recordTerminal({ cause: 'unreachable', code: 'mode-unconfirmed' });
      throw new Error(detail);
    });

    const result = runBackgroundOutputCorrection(jsonRequest, owner, submit);
    await expect(result).rejects.toMatchObject({ cause: 'unreachable', code: 'mode-unconfirmed' });
    const error: unknown = await result.catch((failure: unknown) => failure);
    expect(String(error)).not.toContain(detail);
    expect(JSON.stringify(error)).not.toContain(detail);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('does not submit a first prompt if already cancelled', async () => {
    const controller = new AbortController();
    const owner = openOwner(controller.signal);
    controller.abort(new Error('private abort reason'));
    const submit = jest.fn();

    await expect(runBackgroundOutputCorrection(jsonRequest, owner, submit)).rejects.toMatchObject({
      cause: 'cancelled',
    });
    expect(submit).not.toHaveBeenCalled();
  });

  it('does not correct after cancellation during validation', async () => {
    const controller = new AbortController();
    const owner = openOwner(controller.signal);
    const submit = jest.fn(async () => 'plain text');

    await expect(runBackgroundOutputCorrection({
      prompt,
      validateText: () => {
        controller.abort();
        return { ok: false };
      },
      maxCorrections: 1,
    }, owner, submit)).rejects.toMatchObject({ cause: 'cancelled' });
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('does not correct when the owner deadline expires before a second turn', async () => {
    jest.useFakeTimers();
    const owner = openOwner(undefined, 1);
    const submit = jest.fn(() => new Promise<string>((resolve) => {
      setTimeout(() => resolve('invalid JSON'), 1);
    }));
    const result = runBackgroundOutputCorrection(jsonRequest, owner, submit);
    const assertion = expect(result).rejects.toMatchObject({ cause: 'timeout' });

    await jest.advanceTimersByTimeAsync(1);
    await assertion;
    expect(submit).toHaveBeenCalledTimes(1);
  });
});
