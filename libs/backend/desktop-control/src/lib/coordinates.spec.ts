import type {
  CaptureResult,
  LogicalRect,
  MonitorInfo,
} from '@ptah-extension/desktop-control-contracts';
import {
  capturePixelToLogical,
  isRectInside,
  monitorAt,
  rebaseToPrimary,
  rectToMonitorPhysical,
  toMonitorPhysical,
} from './coordinates';

import { deriveMonitorId } from './monitor-id';

function makeMonitor(
  id: string,
  isPrimary: boolean,
  bounds: LogicalRect,
  scaleFactor: number,
  physicalWidth = Math.round(bounds.width * scaleFactor),
  physicalHeight = Math.round(bounds.height * scaleFactor),
): MonitorInfo {
  return {
    id,
    isPrimary,
    bounds,
    physicalSize: { width: physicalWidth, height: physicalHeight },
    scaleFactor,
  };
}

describe('coordinates', () => {
  const m0 = deriveMonitorId('primary');
  const m1 = deriveMonitorId('left');
  const m2 = deriveMonitorId('right');
  const m3 = deriveMonitorId('top');

  const primary = makeMonitor(
    m0,
    true,
    { x: 0, y: 0, width: 1920, height: 1080 },
    1,
  );
  const leftHiDpi = makeMonitor(
    m1,
    false,
    { x: -1280, y: -200, width: 1280, height: 720 },
    1.5,
  );
  const rightScaled125 = makeMonitor(
    m2,
    false,
    { x: 1920, y: 0, width: 1600, height: 900 },
    1.25,
  );
  const topRetina = makeMonitor(
    m3,
    false,
    { x: 0, y: -900, width: 1440, height: 900 },
    2,
  );

  describe('monitorAt (half-open bounds)', () => {
    const monitors = [primary, leftHiDpi, rightScaled125, topRetina];

    it('includes top-left corner and excludes bottom-right half-open edge', () => {
      expect(monitorAt(monitors, { x: 0, y: 0 })?.id).toBe(m0);
      expect(monitorAt(monitors, { x: 1919, y: 1079 })?.id).toBe(m0);
      expect(monitorAt(monitors, { x: 1919.99, y: 1079.99 })?.id).toBe(m0);
      // At x = 1920, half-open primary [0, 1920) ends and right monitor [1920, 3520) starts.
      expect(monitorAt(monitors, { x: 1920, y: 0 })?.id).toBe(m2);
      // Beyond primary bottom edge (y = 1080) is outside.
      expect(monitorAt(monitors, { x: 100, y: 1080 })).toBeUndefined();
      // Right monitor right edge (1920 + 1600 = 3520) is outside.
      expect(monitorAt(monitors, { x: 3520, y: 100 })).toBeUndefined();
    });

    it('handles negative coordinates across left and top monitors', () => {
      expect(monitorAt(monitors, { x: -1280, y: -200 })?.id).toBe(m1);
      expect(monitorAt(monitors, { x: -1, y: 519 })?.id).toBe(m1);
      expect(monitorAt(monitors, { x: -1281, y: 0 })).toBeUndefined();
      expect(monitorAt(monitors, { x: 0, y: -900 })?.id).toBe(m3);
      expect(monitorAt(monitors, { x: 1439, y: -1 })?.id).toBe(m3);
      expect(monitorAt(monitors, { x: 0, y: 520 })?.id).toBe(m0);
    });

    it('returns undefined for non-finite coordinates', () => {
      expect(monitorAt(monitors, { x: Number.NaN, y: 0 })).toBeUndefined();
      expect(
        monitorAt(monitors, { x: 0, y: Number.POSITIVE_INFINITY }),
      ).toBeUndefined();
    });
  });

  describe('isRectInside', () => {
    const outer: LogicalRect = { x: -100, y: -50, width: 200, height: 100 };

    it('never lets the end-edge allowance reach one full physical pixel at an extreme scale', () => {
      const scale = 2 ** 20;
      const extremeOuter: LogicalRect = {
        x: -(2 ** 27),
        y: 0,
        width: 1920 / scale,
        height: 10,
      };
      // Starts on pixel 1919 and spans two pixels, so it ends at pixel 1921.
      const overhang: LogicalRect = {
        x: extremeOuter.x + 1919 / scale,
        y: 0,
        width: 2 / scale,
        height: 5,
      };
      expect(isRectInside(extremeOuter, overhang, scale)).toBe(false);
      // The last pixel alone stays inside.
      expect(
        isRectInside(extremeOuter, { ...overhang, width: 1 / scale }, scale),
      ).toBe(true);
    });

    it('accepts full monitor rect and interior rects including exact right/bottom boundary', () => {
      expect(isRectInside(outer, outer)).toBe(true);
      expect(
        isRectInside(outer, { x: -100, y: -50, width: 50, height: 50 }),
      ).toBe(true);
      expect(isRectInside(outer, { x: 50, y: 0, width: 50, height: 50 })).toBe(
        true,
      );
    });

    it('rejects rects extending outside any edge or having non-positive size', () => {
      expect(
        isRectInside(outer, { x: -101, y: -50, width: 50, height: 50 }),
      ).toBe(false);
      expect(isRectInside(outer, { x: 50, y: 0, width: 51, height: 50 })).toBe(
        false,
      );
      expect(isRectInside(outer, { x: 0, y: 0, width: 0, height: 10 })).toBe(
        false,
      );
      expect(isRectInside(outer, { x: 0, y: 0, width: 10, height: -5 })).toBe(
        false,
      );
    });

    it('accepts inverse-mapped last-pixel regions at scale 1.25 and rejects overhangs or excluded-edge starts', () => {
      const scaledOuter: LogicalRect = {
        x: -1536,
        y: -864,
        width: 1536,
        height: 864,
      };
      const scale = 1.25;
      const capture: Pick<
        CaptureResult,
        'monitorOrigin' | 'raster' | 'scaleFactor'
      > = {
        monitorOrigin: { x: scaledOuter.x, y: scaledOuter.y },
        raster: { x: 0, y: 0, width: 1920, height: 1080 },
        scaleFactor: scale,
      };
      const lastCol = capturePixelToLogical(capture, { x: 1919, y: 0 });
      const lastRow = capturePixelToLogical(capture, { x: 0, y: 1079 });
      const onePx = 1 / scale;

      expect(
        isRectInside(scaledOuter, {
          x: lastCol.x,
          y: lastRow.y,
          width: onePx,
          height: onePx,
        }),
      ).toBe(true);

      // Genuine overhang beyond right or bottom edge must still fail.
      expect(
        isRectInside(scaledOuter, {
          x: lastCol.x,
          y: lastRow.y,
          width: onePx * 2,
          height: onePx,
        }),
      ).toBe(false);
      expect(
        isRectInside(scaledOuter, {
          x: lastCol.x,
          y: lastRow.y,
          width: onePx,
          height: onePx * 2,
        }),
      ).toBe(false);
      expect(
        isRectInside(scaledOuter, {
          x: lastCol.x,
          y: lastRow.y,
          width: onePx + 1e-6,
          height: onePx,
        }),
      ).toBe(false);

      // Starts on the excluded right/bottom edge must be rejected.
      const excludedCol = capturePixelToLogical(capture, { x: 1920, y: 0 });
      const excludedRow = capturePixelToLogical(capture, { x: 0, y: 1080 });
      expect(
        isRectInside(scaledOuter, {
          x: excludedCol.x,
          y: scaledOuter.y,
          width: onePx,
          height: onePx,
        }),
      ).toBe(false);
      expect(
        isRectInside(scaledOuter, {
          x: scaledOuter.x,
          y: excludedRow.y,
          width: onePx,
          height: onePx,
        }),
      ).toBe(false);
    });
  });

  describe('toMonitorPhysical', () => {
    it.each([
      {
        name: 'scale 1 primary',
        monitor: primary,
        point: { x: 100, y: 200 },
        expected: { x: 100, y: 200 },
      },
      {
        name: 'scale 1.25 right monitor',
        monitor: rightScaled125,
        point: { x: 1923, y: 4 },
        expected: { x: 3, y: 5 },
      },
      {
        name: 'scale 1.5 negative monitor',
        monitor: leftHiDpi,
        point: { x: -1279, y: -199 },
        expected: { x: 1, y: 1 },
      },
      {
        name: 'scale 2 top monitor',
        monitor: topRetina,
        point: { x: 10.5, y: -899.25 },
        expected: { x: 21, y: 1 },
      },
      {
        name: 'clamped to last pixel at boundary',
        monitor: leftHiDpi,
        point: { x: 0, y: 520 },
        expected: { x: 1919, y: 1079 },
      },
      {
        name: 'clamped to origin when before monitor',
        monitor: primary,
        point: { x: -10, y: -5 },
        expected: { x: 0, y: 0 },
      },
    ])('$name', ({ monitor, point, expected }) => {
      const result = toMonitorPhysical(monitor, point);
      expect(result).toEqual(expected);
      expect(Object.is(result.x, -0)).toBe(false);
      expect(Object.is(result.y, -0)).toBe(false);
    });
  });

  describe('rectToMonitorPhysical and capturePixelToLogical', () => {
    it('scales regions at 1, 1.25, 1.5, and 2 across positive and negative monitors', () => {
      expect(
        rectToMonitorPhysical(primary, { x: 10, y: 20, width: 30, height: 40 }),
      ).toEqual({ x: 10, y: 20, width: 30, height: 40 });

      expect(
        rectToMonitorPhysical(rightScaled125, {
          x: 1921,
          y: 1,
          width: 2,
          height: 2,
        }),
      ).toEqual({ x: 1, y: 1, width: 3, height: 3 });

      expect(
        rectToMonitorPhysical(topRetina, {
          x: 10,
          y: -890,
          width: 5,
          height: 5,
        }),
      ).toEqual({ x: 20, y: 20, width: 10, height: 10 });
    });

    it('handles fractional region start at scale 1.5 and x = 1 using capturePixelToLogical', () => {
      const monitor15 = makeMonitor(
        m0,
        true,
        { x: 0, y: 0, width: 1000, height: 1000 },
        1.5,
      );
      const raster = rectToMonitorPhysical(monitor15, {
        x: 1,
        y: 0,
        width: 2,
        height: 2,
      });
      // floor(1 * 1.5) = 1, ceil(3 * 1.5) = 5 -> width = 4
      expect(raster).toEqual({ x: 1, y: 0, width: 4, height: 3 });

      const capture: Pick<
        CaptureResult,
        'monitorOrigin' | 'raster' | 'scaleFactor'
      > = {
        monitorOrigin: { x: monitor15.bounds.x, y: monitor15.bounds.y },
        raster,
        scaleFactor: monitor15.scaleFactor,
      };
      const firstPixelLogical = capturePixelToLogical(capture, { x: 0, y: 0 });
      // Physical pixel 1 maps to logical 1 / 1.5 = 0.666..., which precedes requested x = 1.
      expect(firstPixelLogical.x).toBeCloseTo(2 / 3, 10);
      expect(firstPixelLogical.x).toBeLessThan(1);
      expect(firstPixelLogical.y).toBe(0);
    });

    it('handles a clipped last pixel at physicalSize edge using capturePixelToLogical', () => {
      // Logical width 1000 at scale 1.5 would be 1500 px, clipped by 1 px to 1499.
      const clippedMonitor = makeMonitor(
        m1,
        false,
        { x: -1000, y: 0, width: 1000, height: 1000 },
        1.5,
        1499,
        1500,
      );
      const raster = rectToMonitorPhysical(clippedMonitor, {
        x: -2,
        y: 0,
        width: 2,
        height: 1,
      });
      // relLeft = 998 -> floor(1497) = 1497; relRight = 1000 -> ceil(1500) = 1500 -> clamped to 1499
      expect(raster).toEqual({ x: 1497, y: 0, width: 2, height: 2 });

      const capture: Pick<
        CaptureResult,
        'monitorOrigin' | 'raster' | 'scaleFactor'
      > = {
        monitorOrigin: {
          x: clippedMonitor.bounds.x,
          y: clippedMonitor.bounds.y,
        },
        raster,
        scaleFactor: clippedMonitor.scaleFactor,
      };
      const lastPixelLogical = capturePixelToLogical(capture, {
        x: raster.width - 1,
        y: 0,
      });
      // Physical pixel 1498 on monitor starting at x = -1000 -> -1000 + 1498 / 1.5
      expect(lastPixelLogical.x).toBeCloseTo(-1000 + 1498 / 1.5, 10);
      expect(lastPixelLogical.x).toBeLessThan(0);
    });

    it.each([
      {
        name: '125% scale with negative origin (-1536, -864) and raster offset (1, 3)',
        bounds: { x: -1536, y: -864, width: 1536, height: 864 },
        scaleFactor: 1.25,
        raster: { x: 1, y: 3, width: 16, height: 12 },
      },
      {
        name: '150% scale with negative origin (-1920, -1080) and raster offset (7, 11)',
        bounds: { x: -1920, y: -1080, width: 1280, height: 720 },
        scaleFactor: 1.5,
        raster: { x: 7, y: 11, width: 18, height: 15 },
      },
    ])(
      'preserves exact pixel and rectangle edge round trips at $name',
      ({ bounds, scaleFactor, raster }) => {
        const monitor = makeMonitor(m1, false, bounds, scaleFactor);
        const capture: Pick<
          CaptureResult,
          'monitorOrigin' | 'raster' | 'scaleFactor'
        > = {
          monitorOrigin: { x: monitor.bounds.x, y: monitor.bounds.y },
          raster,
          scaleFactor,
        };

        for (let py = 0; py < raster.height; py += 1) {
          for (let px = 0; px < raster.width; px += 1) {
            const logical = capturePixelToLogical(capture, { x: px, y: py });
            expect(toMonitorPhysical(monitor, logical)).toEqual({
              x: raster.x + px,
              y: raster.y + py,
            });
          }
        }

        const topLeft = capturePixelToLogical(capture, { x: 0, y: 0 });
        const bottomRight = capturePixelToLogical(capture, {
          x: raster.width,
          y: raster.height,
        });
        expect(
          rectToMonitorPhysical(monitor, {
            x: topLeft.x,
            y: topLeft.y,
            width: bottomRight.x - topLeft.x,
            height: bottomRight.y - topLeft.y,
          }),
        ).toEqual(raster);
      },
    );
  });

  describe('rebaseToPrimary', () => {
    it('shifts all monitors so primary top-left becomes (0, 0)', () => {
      const input = [
        makeMonitor(m0, false, { x: 0, y: 0, width: 1920, height: 1080 }, 1),
        makeMonitor(
          m1,
          true,
          { x: 1920, y: 100, width: 2560, height: 1440 },
          1.25,
        ),
      ];
      const rebased = rebaseToPrimary(input);
      expect(rebased[0].bounds).toEqual({
        x: -1920,
        y: -100,
        width: 1920,
        height: 1080,
      });
      expect(rebased[1].bounds).toEqual({
        x: 0,
        y: 0,
        width: 2560,
        height: 1440,
      });
      // Pure: input is untouched.
      expect(input[1].bounds.x).toBe(1920);
    });

    it('preserves coordinates when primary is already at (0, 0) and avoids -0', () => {
      const rebased = rebaseToPrimary([primary, leftHiDpi]);
      expect(rebased[0].bounds).toEqual({
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
      });
      expect(Object.is(rebased[0].bounds.x, -0)).toBe(false);
      expect(rebased[1].bounds).toEqual(leftHiDpi.bounds);
    });
  });
});
