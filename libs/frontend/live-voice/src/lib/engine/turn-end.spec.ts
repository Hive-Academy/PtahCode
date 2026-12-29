import {
  classifyDraft,
  classifyDraftSegments,
  HANDS_FREE_PRESET_WAITS,
  presetFromSendWaitMs,
  snapshotAllowed,
  snapshotProviderAllowed,
  CLOUD_STT_SNAPSHOTS,
  waitForClass,
  type TurnEndClass,
} from './turn-end';
import type { VoiceProviderReadiness } from '../state/voice-state.types';

describe('classifyDraft', () => {
  const corpus: readonly [string, TurnEndClass][] = [
    // English questions (end mark + question words, including contractions)
    ['Is the build passing?', 'question'],
    ['What is the status of the pipeline?', 'question'],
    ['How do we fix this failure?', 'question'],
    ['Why did the tests fail', 'question'],
    ['When does the cron job run?', 'question'],
    ['Where is the voice service defined', 'question'],
    ['Who changed that file', 'question'],
    ['Which branch has the fix', 'question'],
    ['Can you check the logs?', 'question'],
    ['Could we simplify this helper?', 'question'],
    ['Should I merge this PR?', 'question'],
    ['Are there any failing specs?', 'question'],
    ['Do we need a migration?', 'question'],
    ['Does it work on Electron?', 'question'],
    ['Did the CI check finish?', 'question'],
    ['Will this break existing callers?', 'question'],
    ['Would you mind reviewing this?', 'question'],
    ["What's the current error", 'question'],
    ["How's the build looking", 'question'],

    // D6 conservative question-word removals (must NOT classify as question without ?)
    ['Do the refactor', 'none'],
    ['When the tests pass', 'none'],
    ['Is the build', 'none'],
    ['Can you check the logs', 'none'],
    ['Could we simplify this helper', 'none'],
    ['Should I merge this PR', 'none'],
    ['Are there any failing specs', 'none'],
    ['Does it work on Electron', 'none'],
    ['Did the CI check finish', 'none'],
    ['Will this break existing callers', 'none'],
    ['Would you mind reviewing this', 'none'],
    ['من فضلك اعمل', 'none'],
    ['من الملف ده', 'none'],
    ['من المسؤول عن الملف ده', 'none'],

    // Arabic questions (؟ and Egyptian/MSA conservative question words)
    ['عايز تعمل كده؟', 'question'],
    ['المشروع جاهز للرفع؟', 'question'],
    ['من المسؤول عن الملف ده؟', 'question'],
    ['هل الاختبارات نجحت', 'question'],
    ['هَلْ خلصت التعديل', 'question'],
    ['ليه البيلد وقع', 'question'],
    ['لماذا فشل الاختبار', 'question'],
    ['ازاي نصلح المشكلة دي', 'question'],
    ['إزاي نشغل السيرفر', 'question'],
    ['كيف نتحقق من النتيجة', 'question'],
    ['امتى هنخلص المهمة دي', 'question'],
    ['إمتى هيبدأ البث', 'question'],
    ['متى ينتهي التنفيذ', 'question'],
    ['فين ملف الإعدادات', 'question'],
    ['أين يوجد التقرير', 'question'],
    ['مين اللي غير الكود ده', 'question'],
    ['ايه اللي حصل في السيرفر', 'question'],
    ['إيه الخطوة الجاية', 'question'],
    ['ماذا حدث للخدمة', 'question'],
    ['كام ملف اتعدل', 'question'],

    // English statements
    ['Check the build status.', 'statement'],
    ['Run the unit tests now!', 'statement'],
    ['Everything passed cleanly.', 'statement'],
    ['Stop the background worker.', 'statement'],

    // Arabic statements (including Urdu/Arabic full stop ۔)
    ['خلصت الشغل دلوقتي.', 'statement'],
    ['راجع التعديلات دي!', 'statement'],
    ['ابعت الرسالة حالا۔', 'statement'],
    ['تم تشغيل الاختبارات بنجاح.', 'statement'],

    // Mixed Arabic + English
    ['ليه الـ build بيفشل؟', 'question'],
    ['هل الـ tests شغالة كويس', 'question'],
    ['شغّل الـ tests دلوقتي.', 'statement'],
    ['خلينا نعمل commit للتعديلات.', 'statement'],
    ['ابعت الـ PR لو سمحت', 'none'],
    ['افتح ملف config حالا', 'none'],

    // No end mark
    ['', 'none'],
    ['   ', 'none'],
    ['Check the build status', 'none'],
    ['Run the lint on live-voice', 'none'],
    ['ابعت الرسالة دلوقتي', 'none'],
    ['شوف التغييرات الجديدة', 'none'],

    // Open clauses (must override faster classes, including question words)
    ['Run the tests and', 'open'],
    ['First update the parser,', 'open'],
    ['What about the', 'open'],
    ['Why did it fail and', 'open'],
    ['أنا شايف إن الـ', 'open'],
    ['عايز أعمل refactor للـ', 'open'],
    ['هل هذا الـ', 'open'],
    ['خلاص كده، يعني', 'open'],
    ['الموضوع ده مهم، بس', 'open'],
    ['اللي هو...', 'open'],

    // Cut fragments with a stray added full stop
    ['أنا شايف إن الـ.', 'open'],
    ['عايز أعمل refactor للـ.', 'open'],
    ['Run the tests and.', 'open'],
    ['كده تمام و.', 'open'],
    ['قارن هذا مَعَ.', 'open'],

    // Multi-sentence drafts: classify by the last sentence
    ['What is the status? Check the logs', 'none'],
    ['Check the logs. What is the status', 'question'],
    ['Where is the bug? Fix it.', 'statement'],
    ['Check the logs. Run the tests,', 'open'],
    ['Run the tests... and', 'open'],
    ['Check v1.2 now', 'none'],
  ];

  it('covers at least 60 entries in the corpus', () => {
    expect(corpus.length).toBeGreaterThanOrEqual(60);
  });

  it.each(corpus)('classifies %j as %s', (text, expected) => {
    expect(classifyDraft(text)).toBe(expected);
  });

  it.each<[readonly string[], TurnEndClass]>([
    [['Can you check the login', 'and also the part about'], 'none'],
    [['Where is the login', 'and also the part about'], 'none'],
    [['Where is the login', 'and also the'], 'open'],
    [['Check the login.', 'Where is the error'], 'question'],
    [['Check the login', 'where is the error'], 'none'],
    [['Where is the login', 'is it working?'], 'question'],
    [['Where is the login', 'check the tests.'], 'statement'],
    [['Check', 'the', 'build so'], 'open'],
    [['Check.', 'Do', 'so'], 'none'],
    [[], 'none'],
  ])('classifies draft segments %j as %s', (segments, expected) => {
    expect(classifyDraftSegments(segments)).toBe(expected);
  });
});

describe('waitForClass and preset helpers', () => {
  it('returns the exact waits for Fast, Normal and Patient presets', () => {
    expect(HANDS_FREE_PRESET_WAITS).toEqual({
      fast: { question: 560, statement: 720, none: 1120, openHoldMax: 1500 },
      normal: { question: 700, statement: 900, none: 1400, openHoldMax: 2500 },
      patient: {
        question: 1120,
        statement: 1440,
        none: 2240,
        openHoldMax: 4000,
      },
    });

    expect(waitForClass('question', 'fast')).toBe(560);
    expect(waitForClass('statement', 'normal')).toBe(900);
    expect(waitForClass('none', 'patient')).toBe(2240);
    expect(waitForClass('open', 'normal')).toBe(2500);
    expect(waitForClass('open')).toBe(2500);
  });

  it('maps commandCenterSendWaitMs thresholds to presets', () => {
    expect(presetFromSendWaitMs(2000)).toBe('fast');
    expect(presetFromSendWaitMs(3000)).toBe('fast');
    expect(presetFromSendWaitMs(3001)).toBe('normal');
    expect(presetFromSendWaitMs(4000)).toBe('normal');
    expect(presetFromSendWaitMs(5000)).toBe('normal');
    expect(presetFromSendWaitMs(5001)).toBe('patient');
    expect(presetFromSendWaitMs(8000)).toBe('patient');
    expect(presetFromSendWaitMs(Number.NaN)).toBe('normal');
  });

  it('enables snapshot transcription for local and cloud STT providers (D52)', () => {
    const local: VoiceProviderReadiness = {
      transcription: true,
      synthesis: true,
      stt: {
        providerId: 'local',
        providerLabel: 'Local',
        modelLabel: 'base',
        ready: true,
        status: 'Ready',
      },
    };
    const cloud: VoiceProviderReadiness = {
      transcription: true,
      synthesis: true,
      stt: {
        providerId: 'elevenlabs',
        providerLabel: 'ElevenLabs',
        modelLabel: 'scribe',
        ready: true,
        status: 'Ready',
      },
    };
    expect(snapshotAllowed(local)).toBe(true);
    expect(CLOUD_STT_SNAPSHOTS).toBe(true);
    expect(snapshotAllowed(cloud)).toBe(true);
    expect(snapshotProviderAllowed('elevenlabs')).toBe(true);
    expect(snapshotProviderAllowed('local')).toBe(true);
    expect(snapshotProviderAllowed(undefined)).toBe(false);
    expect(snapshotAllowed({ transcription: false, synthesis: false })).toBe(
      false,
    );
    expect(snapshotAllowed(null)).toBe(false);
  });
});
