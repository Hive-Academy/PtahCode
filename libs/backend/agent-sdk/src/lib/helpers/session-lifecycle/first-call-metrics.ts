import type {
  FirstCallSections,
  SessionUsageSink,
} from '@ptah-extension/platform-core';
import {
  SDK_SYNTHETIC_MODEL,
  type SDKMessage,
} from '../../types/sdk-types/claude-sdk.types';
import { isSubagentMessage } from './root-quiet';

export type SectionLengths = {
  -readonly [K in keyof FirstCallSections]: number | null;
};

export function emptySections(): SectionLengths {
  return {
    identity_chars: 0,
    core_chars: 0,
    full_preamble_chars: 0,
    ui_chars: 0,
    user_system_chars: 0,
    style_chars: 0,
    guidance_chars: 0,
    memory_snapshot_chars: 0,
    named_corpus_chars: 0,
    phase_chars: 0,
    skills_chars: 0,
    recall_chars: 0,
    symbols_chars: 0,
    host_system_chars: 0,
    sdk_preset_chars: null,
  };
}

function counter(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

/** One instance per launch. No cross-query state or session identifiers. */
export class FirstCallMetricsTap {
  constructor(private sink: Pick<SessionUsageSink, 'recordFirstCall'> | null) {}

  release(): void {
    this.sink = null;
  }

  observe(message: SDKMessage, sections?: FirstCallSections): void {
    const sink = this.sink;
    if (
      !sink ||
      !sections ||
      message.type !== 'assistant' ||
      isSubagentMessage(message)
    )
      return;
    if (
      message.error ||
      !message.message ||
      message.message.model === SDK_SYNTHETIC_MODEL ||
      ('isReplay' in message && message.isReplay) ||
      ('isSynthetic' in message && message.isSynthetic) ||
      ('isApiErrorMessage' in message && message.isApiErrorMessage)
    )
      return;

    this.release();
    try {
      const usage = message.message.usage;
      const lengths = emptySections();
      for (const key of Object.keys(lengths) as (keyof FirstCallSections)[]) {
        lengths[key] = counter(sections[key]);
      }
      const sample = Object.freeze({
        ...lengths,
        input_tokens: counter(usage?.input_tokens),
        cache_creation_input_tokens: counter(
          usage?.cache_creation_input_tokens,
        ),
        cache_read_input_tokens: counter(usage?.cache_read_input_tokens),
      });
      // degradation-audit: optional-capability — local first-call metrics are best effort; by the privacy rule a write failure must not reach the logs.
      void sink.recordFirstCall?.(sample).catch(() => undefined);
    } catch {
      // A synchronous writer failure must also stay out of the stream error path.
    }
  }
}
