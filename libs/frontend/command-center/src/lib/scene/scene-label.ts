import type { CommandWorkNode } from '../model/command-center.store';

export type MeasureLabelText = (text: string, mono: boolean) => number;
export interface SceneLabelDisplay {
  readonly text: string;
  readonly tag: string | null;
  readonly full: string;
}
export const TITLE_BUDGET = 104;
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const graphemes = (text: string) =>
  Array.from(segmenter.segment(text), (part) => part.segment);
const normalize = (s: string) =>
  s
    .replace(
      /[\p{Cc}\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/gu,
      '',
    )
    .replace(/\s+/g, ' ')
    .trim()
    .normalize('NFC') || 'Untitled';
// Compatibility forms compare equal. Cross-script homoglyphs (Latin a / Cyrillic а) remain distinct.
const key = (s: string) => s.replace(/[\u200c\u200d]/g, '').normalize('NFKC');
const tagWidth = (tag: string, measure: MeasureLabelText) =>
  measure(tag, true) + 12;

export function fitMiddle(
  label: string,
  maxPx: number,
  measure: MeasureLabelText,
): string {
  if (measure(label, false) <= maxPx) return label;
  const g = graphemes(label),
    segment = label.match(/[-_./][^-_./]*$/)?.[0];
  const preferred = Math.min(
    9,
    Math.max(6, segment ? graphemes(segment).length + 1 : 0),
  );
  for (let tail = preferred; tail >= 1; tail--) {
    const suffix = g.slice(-tail).join('');
    for (let head = g.length - tail - 1; head >= 1; head--) {
      const t =
        g
          .slice(0, head)
          .join('')
          .replace(/[-_./\s]$/, '') +
        '…' +
        suffix;
      if (measure(t, false) <= maxPx) return t;
    }
  }
  const last = '…' + g[g.length - 1];
  return measure(last, false) <= maxPx ? last : '…';
}

export function diffWindow(
  label: string,
  others: readonly string[],
  maxPx: number,
  measure: MeasureLabelText,
): string | null {
  const g = graphemes(label);
  let prefix = 0;
  for (const other of others) {
    const chars = graphemes(other);
    let i = 0;
    while (i < g.length && g[i] === chars[i]) i++;
    prefix = Math.max(prefix, i);
  }
  const start = Math.max(3, prefix - 1);
  const head = g.slice(0, 3).join('') + '…';
  for (let end = Math.max(start + 1, g.length); end > start; end--) {
    const t = head + g.slice(start, end).join('') + (end < g.length ? '…' : '');
    if (measure(t, false) <= maxPx) return t;
  }
  return null;
}

function hashChip(id: string) {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++)
    hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return '#' + (hash >>> 0).toString(36).padStart(7, '0').slice(-5);
}
interface Entry {
  raw: string;
  id: string;
  root: boolean;
  full: string;
  text: string;
  tag: string | null;
}
function collisions(entries: Entry[], keyOf: (e: Entry) => string) {
  const groups = new Map<string, Entry[]>();
  for (const e of entries) {
    const k = keyOf(e),
      group = groups.get(k) ?? [];
    group.push(e);
    groups.set(k, group);
  }
  return [...groups.values()].filter((g) => g.length > 1);
}
function headKey(e: Entry) {
  const index = e.text.indexOf('…');
  return index < 0 ? 'V:' + key(e.text) : 'T:' + key(e.text.slice(0, index));
}
const visible = (e: Entry) => key(e.text + (e.tag ? ' ' + e.tag : ''));
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function labelDisplays(
  list: readonly Pick<CommandWorkNode, 'id' | 'label' | 'kind'>[],
  measure: MeasureLabelText,
): ReadonlyMap<string, SceneLabelDisplay> {
  const entries: Entry[] = list.map((n) => {
    const full = normalize(n.label);
    return {
      raw: n.id,
      id: n.id.normalize('NFC'),
      root: n.kind === 'root',
      full,
      text: fitMiddle(full, TITLE_BUDGET, measure),
      tag: null,
    };
  });
  entries.sort(
    (a, b) =>
      Number(b.root) - Number(a.root) ||
      compare(a.id, b.id) ||
      compare(a.raw, b.raw),
  );

  function tagEntry(e: Entry, base: string, ordinal = 1) {
    const suffix = ordinal === 1 ? '' : '.' + ordinal;
    // A wider host monospace font may leave fewer digits for the hash.
    while (base.length > 2 && tagWidth(base + suffix, measure) > 72)
      base = '#' + base.slice(2);
    e.tag = base + suffix;
    e.text = fitMiddle(
      e.full,
      TITLE_BUDGET - tagWidth(e.tag, measure),
      measure,
    );
  }

  for (const group of collisions(entries, headKey)) {
    if (
      group.some((e) => e.root) ||
      new Set(group.map((e) => key(e.full))).size !== group.length
    )
      continue;
    const labels = group.map((e) => e.full);
    const windows = labels.map((label) =>
      diffWindow(
        label,
        labels.filter((l) => l !== label),
        TITLE_BUDGET,
        measure,
      ),
    );
    if (
      windows.every((w): w is string => w !== null) &&
      new Set(windows.map(key)).size === group.length
    ) {
      group.forEach((e, i) => {
        e.text = windows[i];
      });
    }
  }
  for (const group of collisions(entries, headKey)) {
    if (new Set(group.map(visible)).size === group.length) continue;
    const members = group.filter((e) => !e.root);
    const ids = members.map((e) =>
      e.id.replace(/[^a-z0-9]/gi, '').toLowerCase(),
    );
    const counts = new Map<string, number>();
    members.forEach((e, i) => {
      const length = [4, 5].find(
        (k) =>
          ids[i].length >= k &&
          ids.every((id, j) => i === j || id.slice(-k) !== ids[i].slice(-k)),
      );
      const tag = length ? '#' + ids[i].slice(-length) : hashChip(e.id);
      const count = (counts.get(tag) ?? 0) + 1;
      counts.set(tag, count);
      tagEntry(e, tag, count);
    });
  }

  // Literal chip look-alikes and refitted titles can collide across groups.
  for (let pass = 0; pass < 6; pass++) {
    const duplicates = collisions(entries, visible);
    if (!duplicates.length) break;
    const taken = new Set(entries.map(visible));
    for (const group of duplicates) {
      for (const e of group.slice(1)) {
        const [base, ordinal] = (e.tag ?? hashChip(e.id)).split('.');
        for (let i = e.tag ? Number(ordinal ?? 1) + 1 : 1; i <= 99; i++) {
          tagEntry(e, base, i);
          if (!taken.has(visible(e))) break;
        }
        taken.add(visible(e));
      }
    }
  }
  return new Map(
    entries.map(({ raw, text, tag, full }) => [raw, { text, tag, full }]),
  );
}
