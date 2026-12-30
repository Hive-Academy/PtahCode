import {
  nearestInDirection,
  nextInDirectionOrSubject,
  nextInSubjectOrder,
  nextLinked,
  orderNodesBySubject,
} from './keyboard-nav';
const positions = [
  { id: 'a', x: 0, y: 0 },
  { id: 'b', x: 0, y: 2 },
  { id: 'c', x: -2, y: 0 },
  { id: 'd', x: 2, y: 0 },
];
it.each([
  ['up', null],
  ['down', 'b'],
  ['left', 'c'],
  ['right', 'd'],
] as const)('%s navigation', (direction, id) =>
  expect(nearestInDirection(positions, 'a', direction)).toBe(id),
);
it.each([
  [0, 'b'],
  [1, 'c'],
  [2, 'b'],
] as const)('linked %s', (index, id) => {
  expect(
    nextLinked(
      [
        { source: 'a', target: 'c', kind: 'subject', weight: 1 },
        { source: 'a', target: 'b', kind: 'session', weight: 1 },
      ],
      'a',
      index,
    ),
  ).toBe(id);
});
it('falls back to deterministic subject order for coincident or boundary nodes', () => {
  const coincident = [
    { id: 'n1', x: 0, y: 0 },
    { id: 'n2', x: 0, y: 0 },
    { id: 'n3', x: 0, y: 0 },
  ];
  const ordered = orderNodesBySubject([
    { id: 'n1', subject: 'Gamma' },
    { id: 'n2', subject: 'Alpha' },
    { id: 'n3', subject: null },
  ]);
  expect(ordered).toEqual(['n2', 'n1', 'n3']);
  expect(nextInDirectionOrSubject(coincident, ordered, 'n2', 'right')).toBe(
    'n1',
  );
  expect(nextInDirectionOrSubject(coincident, ordered, 'n2', 'left')).toBe(
    'n3',
  );
  expect(nextInDirectionOrSubject(coincident, ordered, 'n3', 'down')).toBe(
    'n2',
  );
});
it('breaks coincident ties by subject order so B is reachable with A=B at (0,0), C at (1,1), D at (-1,-1)', () => {
  const mixed = [
    { id: 'A', x: 0, y: 0 },
    { id: 'B', x: 0, y: 0 },
    { id: 'C', x: 1, y: 1 },
    { id: 'D', x: -1, y: -1 },
  ];
  const ordered = orderNodesBySubject([
    { id: 'A', subject: 'Alpha' },
    { id: 'B', subject: 'Beta' },
    { id: 'C', subject: 'Gamma' },
    { id: 'D', subject: 'Delta' },
  ]);
  expect(ordered).toEqual(['A', 'B', 'D', 'C']);

  // Starting from A at (0,0), forward reaches coincident B before moving to C
  expect(nextInDirectionOrSubject(mixed, ordered, 'A', 'right')).toBe('B');
  expect(nextInDirectionOrSubject(mixed, ordered, 'B', 'right')).toBe('C');

  // From D at (-1,-1), repeated right reaches A -> B -> C
  const fromD1 = nextInDirectionOrSubject(mixed, ordered, 'D', 'right');
  expect(fromD1).toBe('A');
  const fromD2 = nextInDirectionOrSubject(mixed, ordered, 'A', 'right');
  expect(fromD2).toBe('B');

  // From C at (1,1), repeated left reaches B -> A -> D
  const fromC1 = nextInDirectionOrSubject(mixed, ordered, 'C', 'left');
  expect(fromC1).toBe('B');
  const fromC2 = nextInDirectionOrSubject(mixed, ordered, 'B', 'left');
  expect(fromC2).toBe('A');
  const fromC3 = nextInDirectionOrSubject(mixed, ordered, 'A', 'left');
  expect(fromC3).toBe('D');
});

it('visits all 5 isolated nodes unconditionally via nextInSubjectOrder (A,B,C,D,E counterexample)', () => {
  const ordered = orderNodesBySubject([
    { id: 'A', subject: 'A' },
    { id: 'B', subject: 'B' },
    { id: 'C', subject: 'C' },
    { id: 'D', subject: 'D' },
    { id: 'E', subject: 'E' },
  ]);
  const forward: (string | null)[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 6; i++) {
    cursor = nextInSubjectOrder(ordered, cursor, 1);
    forward.push(cursor);
  }
  expect(forward).toEqual(['A', 'B', 'C', 'D', 'E', 'A']);

  const backward: (string | null)[] = [];
  cursor = 'A';
  for (let i = 0; i < 5; i++) {
    cursor = nextInSubjectOrder(ordered, cursor, -1);
    backward.push(cursor);
  }
  expect(backward).toEqual(['E', 'D', 'C', 'B', 'A']);
});
