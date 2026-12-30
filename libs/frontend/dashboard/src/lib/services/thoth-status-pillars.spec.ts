import { deriveThothPillars } from './thoth-status.service';
import type {
  ThothGatewaySummary,
  ThothStatusSummary,
} from './thoth-status.service';

const NOW = 1_700_000_000_000;

function makeSummary(
  overrides: Partial<ThothStatusSummary> = {},
): ThothStatusSummary {
  return {
    memory: { available: true, totalFacts: 5, lastCuratedAt: null },
    knowledge: { available: true, boardsCount: 0, basesCount: 0 },
    skills: { available: true, telemetryEnabled: false },
    cron: { available: true, totalJobs: 0, nextRunAt: null },
    gateway: { available: false, reason: 'desktop-only' },
    isLoading: false,
    lastUpdatedAt: 1,
    errors: {
      memory: null,
      knowledge: null,
      skills: null,
      cron: null,
      gateway: null,
    },
    paused: { memory: false, skills: false },
    ...overrides,
  };
}

function withGateway(gateway: ThothGatewaySummary): ThothStatusSummary {
  return makeSummary({ gateway });
}

describe('deriveThothPillars', () => {
  it('derives the memory tile from total memories with last-curated relative time', () => {
    const m = deriveThothPillars(
      makeSummary({
        memory: {
          available: true,
          totalFacts: 2798,
          lastCuratedAt: NOW - 2 * 3_600_000,
        },
      }),
      NOW,
    ).memory;

    expect(m.value).toBe('2,798');
    expect(m.unit).toBe('memories');
    expect(m.desc).toBe('Curated 2h ago');
    expect(m.available).toBe(true);
    expect(m.accent).toBe('text-base-content');
  });

  it('singularises the memory unit at one memory and reports Not curated yet for null', () => {
    const m = deriveThothPillars(
      makeSummary({
        memory: { available: true, totalFacts: 1, lastCuratedAt: null },
      }),
      NOW,
    ).memory;

    expect(m.value).toBe('1');
    expect(m.unit).toBe('memory');
    expect(m.desc).toBe('Not curated yet');
  });

  it('derives the knowledge tile for local, zero-base, remote, and desktop-only states', () => {
    const local = deriveThothPillars(
      makeSummary({
        knowledge: { available: true, boardsCount: 4, basesCount: 2 },
      }),
      NOW,
    ).knowledge;
    expect(local.value).toBe('4');
    expect(local.unit).toBe('boards');
    expect(local.desc).toBe('2 knowledge bases');
    expect(local.accent).toBe('text-base-content');
    expect(local.available).toBe(true);

    const emptyBases = deriveThothPillars(
      makeSummary({
        knowledge: { available: true, boardsCount: 1, basesCount: 0 },
      }),
      NOW,
    ).knowledge;
    expect(emptyBases.value).toBe('1');
    expect(emptyBases.unit).toBe('board');
    expect(emptyBases.desc).toBe('No knowledge base yet');

    const remote = deriveThothPillars(
      makeSummary({
        knowledge: { available: true, boardsCount: 3, basesCount: null },
      }),
      NOW,
    ).knowledge;
    expect(remote.value).toBe('3');
    expect(remote.unit).toBe('boards');
    expect(remote.desc).toBe('Snapshots of memories');

    const desktopOnly = deriveThothPillars(
      makeSummary({
        knowledge: { available: false, reason: 'desktop-only' },
      }),
      NOW,
    ).knowledge;
    expect(desktopOnly.value).toBe('—');
    expect(desktopOnly.available).toBe(false);
    expect(desktopOnly.desc).toBe('Desktop only');
  });

  it('shows whether skill telemetry is enabled', () => {
    const enabled = deriveThothPillars(
      makeSummary({ skills: { available: true, telemetryEnabled: true } }),
    ).skills;
    const disabled = deriveThothPillars(
      makeSummary({ skills: { available: true, telemetryEnabled: false } }),
    ).skills;

    expect(enabled.value).toBe('On');
    expect(disabled.value).toBe('Off');
    expect(enabled.desc).toBe('Skill telemetry');
    expect(disabled.desc).toBe('Skill telemetry');
  });

  it('marks cron as desktop-only when unavailable for that reason', () => {
    const c = deriveThothPillars(
      makeSummary({ cron: { available: false, reason: 'desktop-only' } }),
    ).cron;

    expect(c.value).toBe('—');
    expect(c.available).toBe(false);
    expect(c.desc).toBe('Desktop only');
  });

  it('shows the running-platform count as the gateway headline metric', () => {
    const g = deriveThothPillars(
      withGateway({
        available: true,
        pendingBindings: 0,
        platforms: [
          { platform: 'telegram', state: 'running' },
          { platform: 'discord', state: 'running' },
          { platform: 'slack', state: 'disabled' },
        ],
      }),
    ).gateway;

    expect(g.value).toBe('2');
    expect(g.unit).toBe('running');
    expect(g.platforms.length).toBe(3);
  });

  it('demotes pending approvals to the gateway description line', () => {
    const g = deriveThothPillars(
      withGateway({
        available: true,
        pendingBindings: 2,
        platforms: [{ platform: 'discord', state: 'running' }],
      }),
    ).gateway;

    expect(g.value).toBe('1');
    expect(g.desc).toBe('2 pending approval');
  });

  it('reports no pending approvals when nothing awaits review', () => {
    const g = deriveThothPillars(
      withGateway({
        available: true,
        pendingBindings: 0,
        platforms: [{ platform: 'discord', state: 'enabled' }],
      }),
    ).gateway;

    expect(g.value).toBe('0');
    expect(g.desc).toBe('no pending approvals');
  });

  it('preserves the gateway desktop-only empty state', () => {
    const g = deriveThothPillars(
      withGateway({ available: false, reason: 'desktop-only' }),
    ).gateway;

    expect(g.value).toBe('—');
    expect(g.desc).toBe('Desktop only');
    expect(g.available).toBe(false);
  });

  it('surfaces per-pillar errors from the summary', () => {
    const pillars = deriveThothPillars(
      makeSummary({
        memory: { available: false, reason: 'error' },
        errors: {
          memory: 'boom',
          knowledge: null,
          skills: null,
          cron: null,
          gateway: null,
        },
      }),
    );

    expect(pillars.memory.error).toBe('boom');
    expect(pillars.memory.available).toBe(false);
  });

  it('marks only the paused pillar, and only memory or skills', () => {
    const pillars = deriveThothPillars(
      makeSummary({ paused: { memory: false, skills: true } }),
    );

    expect(pillars.skills.paused).toBe(true);
    expect(pillars.memory.paused).toBe(false);
    expect(pillars.cron.paused).toBe(false);
    expect(pillars.gateway.paused).toBe(false);
  });

  it('uses high-contrast text-base-content for every pillar headline value', () => {
    const pillars = deriveThothPillars(
      makeSummary({
        memory: { available: true, totalFacts: 12, lastCuratedAt: NOW },
        knowledge: { available: true, boardsCount: 3, basesCount: 1 },
        skills: { available: true, telemetryEnabled: true },
        cron: { available: true, totalJobs: 2, nextRunAt: null },
        gateway: {
          available: true,
          platforms: [
            { platform: 'telegram', state: 'running', lastError: null },
          ],
          pendingBindings: 0,
        },
      }),
      NOW,
    );

    for (const pillar of Object.values(pillars)) {
      expect(pillar.accent).toBe('text-base-content');
    }
  });
});
