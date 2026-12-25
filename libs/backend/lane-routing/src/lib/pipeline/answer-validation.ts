import { appliesLowConfidenceFallback } from '../reasons/confidence';
import type { FallbackCause } from '../reasons/compile-reasons';

/**
 * One validated choice (Requirements 2.6, 4.3, 11.4).
 *
 * An accepted answer names an offered label. Anything else is `bad-output`
 * and the raw text is dropped, so an invented lane or model id cannot
 * appear in the result. A reported confidence below the threshold keeps
 * the offered label as the proposal and falls back.
 */
export interface ChoiceValidation {
  /** Null when the offered label is accepted. */
  readonly cause: FallbackCause | null;
  /**
   * Accepted answers: the chosen option's probability, or the reported
   * confidence when there is no valid map. Rejected proposals: the gated value.
   */
  readonly confidence: number | null;
  /**
   * The offered label when the model named one (`accepted` or
   * `low-confidence`). Null when the text was not an offered label, so an
   * invented id is not kept.
   */
  readonly choice: string | null;
  readonly probabilities?: Readonly<Record<string, number>>;
  /**
   * Set only for `low-confidence`, and only to an offered label.
   * Invented ids are not copied here.
   */
  readonly proposal: {
    readonly option: string;
    readonly confidence: number | null;
  } | null;
}

export function validateChoiceAnswer(input: {
  readonly choice: string | undefined;
  /**
   * Distribution concentration on the System One scale: 0 for an even spread,
   * 1 for one certain option, whatever the option count. Servers differ in the
   * formula (entropy on Ollama, lift on Jev), so it is compared as reported. A
   * source that reports a raw probability converts it with `liftAboveChance`.
   */
  readonly confidence: number | null;
  readonly probabilities?: Readonly<Record<string, number>>;
  readonly offered: ReadonlySet<string>;
}): ChoiceValidation {
  const choice = input.choice;
  if (choice === undefined || !input.offered.has(choice)) {
    return {
      cause: 'bad-output',
      confidence: null,
      choice: null,
      proposal: null,
    };
  }
  const probabilities = input.probabilities;
  const distribution = probabilities && validDistribution(
    choice, probabilities, input.offered, null,
  ) ? probabilities : undefined;
  const { confidence: concentration } = input;
  if (concentration !== null && !(concentration >= 0 && concentration <= 1)) {
    return {
      cause: 'bad-output',
      confidence: null,
      choice: null,
      proposal: null,
    };
  }
  // One option is not a choice, so nothing measures how sure the model is. The
  // map gives every provider the same scale. The reported number is second best.
  const reported = input.offered.size <= 1
    ? null : distribution?.[choice] ?? concentration;
  const confidence = reported !== null && distribution
    ? liftAboveChance(reported, input.offered.size) : reported;
  if (appliesLowConfidenceFallback(confidence)) {
    return {
      cause: 'low-confidence',
      confidence,
      choice,
      proposal: { option: choice, confidence },
    };
  }
  return {
    cause: null, confidence: reported, choice, proposal: null,
    ...(distribution ? { probabilities: distribution } : {}),
  };
}

/**
 * Rescale the probability of the chosen option: 0 at chance, 1 when certain.
 * Never apply it to a System One `confidence`, which is already rescaled.
 * A negative value is not a probability. It stays negative, so validation rejects it.
 */
export function liftAboveChance(probability: number, count: number): number {
  if (probability < 0) return probability;
  return count <= 1 ? 0 : Math.max(0, (probability * count - 1) / (count - 1));
}

export function validDistribution(
  choice: string,
  probabilities: Readonly<Record<string, number>>,
  offered: ReadonlySet<string>,
  confidence: number | null,
): boolean {
  const values = Object.values(probabilities);
  const selected = probabilities[choice];
  const tolerance = 1e-5;
  // Each value may be rounded to four decimals, as in Ollama's published example.
  const sumTolerance = Math.max(tolerance, values.length * 5e-5 + Number.EPSILON);
  return (
    values.length === offered.size &&
    [...offered].every((label) => Object.hasOwn(probabilities, label)) &&
    values.every((p) => Number.isFinite(p) && p >= 0 && p <= 1) &&
    Math.abs(values.reduce((sum, p) => sum + p, 0) - 1) <= sumTolerance &&
    selected === Math.max(...values) &&
    (confidence === null || Math.abs(confidence - selected) <= tolerance)
  );
}
