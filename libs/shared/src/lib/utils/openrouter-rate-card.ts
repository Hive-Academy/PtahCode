import type { ModelPricing } from './pricing.utils';

// Standard text rates in USD per million tokens, retrieved 2026-12-04 from
// https://openrouter.ai/api/v1/models. These value usage at API-equivalent rates.
// Cache storage and additional service fees require usage evidence we do not have.
const textRates = [
  ['google/gemini-4-neon', 3, 15, 0.15],
  ['google/gemini-4-hydrogen', 1.5, 7.5, 0.075],
  ['google/gemini-4-carbon', 4, 20, 0.2],
  ['google/gemini-4-argon', 4, 20, 0.2],
  ['google/gemini-3.8-flash', 0.825, 4.125, 0.0825],
  ['moonshotai/kimi-k2.5', 0.6, 3],
  ['moonshotai/kimi-k2.6', 0.65, 3.41, 0.15],
  ['moonshotai/kimi-k2.7-code', 0.63, 3.5, 0.15],
  ['moonshotai/kimi-k3', 0.192, 15.9, 0.182],
  ['moonshotai/kimi-k3.1-pro', 0.253, 8.8, 0.18],
  ['openai/gpt-oss-120b', 0.03, 0.187, 0.03],
] as const;

export const OPENROUTER_RATE_CARD: Readonly<Record<string, ModelPricing>> = Object.fromEntries(
  textRates.map(([id, input, output, cacheRead]) => [id, {
    inputCostPerToken: input * 1e-6,
    outputCostPerToken: output * 1e-6,
    ...(cacheRead === undefined ? {} : { cacheReadCostPerToken: cacheRead * 1e-6 }),
    provider: id.split('/')[0],
    catalogSource: 'https://openrouter.ai/api/v1/models',
    catalogVersion: '2026-12-04',
  }]),
);
