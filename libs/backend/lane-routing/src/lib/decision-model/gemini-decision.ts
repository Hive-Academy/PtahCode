import { GEMINI_DECISION_MODEL } from '@ptah-extension/shared';
import { z } from 'zod';
import { PROVIDER_OPTION_LIMIT } from '../routing-constants';
import { readBoundedBody } from './bounded-body-reader';
import { GEMINI_DECISION_BASE_URL } from './decision-model.types';
import type {
  SystemOneCallFailure,
  SystemOneCallResult,
  SystemOneClientOptions,
  SystemOneFetch,
} from './system-one.client';
import type { SystemOneQuestions, SystemOneResult } from './system-one.schema';

const probability = z.number().min(0).max(1);
const MAX_RESPONSE_BYTES = 1024 * 1024;
const choiceAnswer = z.object({ choice: z.string() }).passthrough();
const evidenceSchema = z.object({
  confidence: probability.optional(),
  probabilities: z.record(z.string(), probability).optional(),
});
const responseSchema = z.object({
  answers: z.record(z.string(), choiceAnswer),
  usage: z
    .object({
      total_input_tokens: z.number().int().nonnegative(),
      total_output_tokens: z.number().int().nonnegative(),
    })
    .optional(),
  // Feedback is only documented for blocked requests. Never accept a
  // simultaneous answer, or expose the provider's message in diagnostics.
  prompt_feedback: z.never().optional(),
  error: z.never().optional(),
  block_reason: z.never().optional(),
});

export function serializeGeminiDecision(payload: {
  readonly state: unknown;
  readonly questions: SystemOneQuestions;
}): string {
  return JSON.stringify({
    model: GEMINI_DECISION_MODEL,
    input: JSON.stringify(payload.state),
    questions: payload.questions,
  });
}

function validQuestions(questions: SystemOneQuestions): boolean {
  const entries = Object.entries(questions);
  return (
    entries.length >= 1 &&
    entries.length <= 1000 &&
    entries.every(([id, question]) => {
      const labels = Object.keys(question.criteria);
      return (
        /^[A-Za-z0-9_-]{1,64}$/.test(id) &&
        question.type === 'choice' &&
        question.instructions.trim().length > 0 &&
        labels.length >= 2 &&
        labels.length <= PROVIDER_OPTION_LIMIT['gemini-decision'] &&
        labels.every(
          (label) =>
            label.length > 0 &&
            label.trim() === label &&
            Array.from(label).length <= 128 &&
            Buffer.byteLength(label) <= 512 &&
            !/\p{Cc}/u.test(label),
        )
      );
    })
  );
}

function consistentEvidence(
  choice: string,
  { probabilities, confidence }: z.infer<typeof evidenceSchema>,
  criteria: Record<string, string>,
): boolean {
  if (!probabilities) return true;
  const labels = Object.keys(criteria);
  if (
    Object.keys(probabilities).length !== labels.length ||
    !labels.every((label) => Object.hasOwn(probabilities, label))
  )
    return false;
  const values = Object.values(probabilities);
  const selected = probabilities[choice];
  const tolerance = 1e-5;
  return (
    Math.abs(values.reduce((sum, value) => sum + value, 0) - 1) <= tolerance &&
    selected === Math.max(...values) &&
    (confidence === undefined || Math.abs(confidence - selected) <= tolerance)
  );
}

function failure(
  cause: SystemOneCallFailure['cause'],
  detail: string,
): SystemOneCallFailure {
  return { ok: false, cause, detail, notFound: false };
}

/** Both callers own their deadline and transport exception handling. */
export async function callGeminiDecision(
  target: SystemOneClientOptions,
  questions: SystemOneQuestions,
  body: string,
  signal: AbortSignal,
  fetchImpl: SystemOneFetch,
): Promise<SystemOneCallResult> {
  if (
    target.baseUrl !== GEMINI_DECISION_BASE_URL ||
    target.model !== GEMINI_DECISION_MODEL
  ) {
    return failure('provider-error', 'invalid Gemini decision target');
  }
  if (!target.apiKey?.trim() || /\p{Cc}/u.test(target.apiKey)) {
    return failure('auth', 'missing or invalid Gemini API key');
  }
  if (!validQuestions(questions))
    return failure('bad-output', 'invalid Gemini questions');
  const response = await fetchImpl(
    GEMINI_DECISION_BASE_URL + '/v1beta/decisions',
    {
      method: 'POST',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': target.apiKey,
      },
      body,
      signal,
    },
  );
  if (!response.ok || response.status !== 200) {
    void response.body?.cancel().catch(() => {
      // degradation-audit: reported - the caller reports the HTTP failure.
    });
    const detail = 'http ' + response.status;
    if (response.status === 429) return failure('rate-limit', detail);
    const auth = response.status === 401 || response.status === 403;
    return failure(auth ? 'auth' : 'provider-error', detail);
  }
  const bounded = await readBoundedBody(
    { body: response.body ?? null },
    MAX_RESPONSE_BYTES,
    signal,
  );
  if (!bounded.ok) return failure('bad-output', 'Gemini response too large');
  let value: unknown;
  try {
    value = JSON.parse(bounded.text);
  } catch {
    // degradation-audit: reported - the caller logs this typed failure.
    return failure('bad-output', 'invalid Gemini decision JSON');
  }
  const parsed = responseSchema.safeParse(value);
  if (!parsed.success)
    return failure('bad-output', 'blocked or invalid Gemini decision response');
  const { answers: raw, usage } = parsed.data;
  if (Object.keys(raw).length !== Object.keys(questions).length) {
    return failure('bad-output', 'invalid Gemini decision answers');
  }
  const answers: SystemOneResult['answers'] = Object.create(null);
  for (const [id, { criteria }] of Object.entries(questions)) {
    if (!Object.hasOwn(raw, id) || !Object.hasOwn(criteria, raw[id].choice)) {
      return failure('bad-output', 'invalid Gemini decision answers');
    }
    const { choice } = raw[id];
    const evidence = evidenceSchema.safeParse(raw[id]);
    // A partial distribution cannot substantiate confidence. Keep the choice.
    answers[id] = {
      type: 'choice',
      choice,
      ...(evidence.success &&
      consistentEvidence(choice, evidence.data, criteria)
        ? evidence.data
        : {}),
    };
  }
  return {
    ok: true,
    result: {
      model: GEMINI_DECISION_MODEL,
      answers,
      ...(usage
        ? {
            usage: {
              input_tokens: usage.total_input_tokens,
              output_tokens: usage.total_output_tokens,
            },
          }
        : {}),
    },
  };
}
