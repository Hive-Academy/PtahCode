/**
 * The three zones of the system map, in the order they show: ready-made
 * (adopt), built by you (build), outside services (outside). The map itself is
 * plain CSS: every zone is a grid of part cards whose height follows its
 * content, so no geometry is computed here.
 */

export type MapZoneId = 'adopt' | 'build' | 'outside';

export interface MapZoneInfo {
  id: MapZoneId;
  title: string;
  blurb: string;
}

export const MAP_ZONES: readonly MapZoneInfo[] = [
  {
    id: 'adopt',
    title: 'Ready-made (adopt)',
    blurb: 'Services you plug in instead of writing them.',
  },
  {
    id: 'build',
    title: 'Built by you (build)',
    blurb: 'Code your team writes.',
  },
  {
    id: 'outside',
    title: 'Outside services (outside)',
    blurb: 'Run by another company. You connect to them.',
  },
];
