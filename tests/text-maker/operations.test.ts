import { describe, expect, it } from 'vitest';
import { booleanPathData, dividePathData } from '../../src/3d-text-maker/geometry/boolean';
import { strokePathToPathData } from '../../src/3d-text-maker/geometry/stroke';
import {
  chooseExtrudeKeepPath,
  cleanExtrudePath,
  extrudeBetweenPaths,
  unionExtrudeWithPaths,
} from '../../src/3d-text-maker/geometry/extrude';
import {
  createEnvelopeGrid,
  createEnvelopeSideMapper,
  createEnvelopeSides,
  createPerspectiveQuad,
  evaluateEnvelopeSide,
  setEnvelopeSideThroughPoint,
  warpPathDataWithEnvelope,
  warpPathDataWithEnvelopeSides,
  warpPathDataWithPerspective,
} from '../../src/3d-text-maker/geometry/warp';
import {
  accumulateMaxCopy,
  euclideanDistanceField,
  glowCopyCount,
  interpolatePathData,
} from '../../src/3d-text-maker/geometry/glow';
import {
  createEllipsePath,
  createRectPath,
  flattenPathData,
  getPathBounds,
  parsePathD,
  pathAreaAbs,
  pathToD,
  pointInPathData,
} from '../../src/3d-text-maker/geometry/path';

describe('boolean operations', () => {
  it('unites two overlapping rectangles into one path', () => {
    const a = createRectPath(0, 0, 100, 100);
    const b = createRectPath(50, 0, 100, 100);
    const result = booleanPathData(
      [
        { path: a, fillRule: 'nonzero' },
        { path: b, fillRule: 'nonzero' },
      ],
      'union',
    )!;
    expect(result).not.toBeNull();
    expect(result.path).toHaveLength(1);
    const bounds = getPathBounds(result.path)!;
    expect(bounds.minX).toBeCloseTo(0, 2);
    expect(bounds.maxX).toBeCloseTo(150, 2);
    expect(bounds.maxY).toBeCloseTo(100, 2);
    expect(pointInPathData(result.path, { x: 25, y: 50 }, result.fillRule)).toBe(true);
    expect(pointInPathData(result.path, { x: 125, y: 50 }, result.fillRule)).toBe(true);
  });

  it('subtracts an inner rectangle to create a hole', () => {
    const outer = createRectPath(0, 0, 100, 100);
    const inner = createRectPath(25, 25, 50, 50);
    const result = booleanPathData(
      [
        { path: outer, fillRule: 'nonzero' },
        { path: inner, fillRule: 'nonzero' },
      ],
      'difference',
    )!;
    expect(result.path.length).toBeGreaterThanOrEqual(2);
    expect(pointInPathData(result.path, { x: 10, y: 10 }, result.fillRule)).toBe(true);
    expect(pointInPathData(result.path, { x: 50, y: 50 }, result.fillRule)).toBe(false);
  });

  it('keeps curves when intersecting two circles', () => {
    const a = createEllipsePath(0, 0, 50, 50);
    const b = createEllipsePath(50, 0, 50, 50);
    const result = booleanPathData(
      [
        { path: a, fillRule: 'nonzero' },
        { path: b, fillRule: 'nonzero' },
      ],
      'intersection',
    )!;
    const bounds = getPathBounds(result.path)!;
    expect(bounds.minX).toBeCloseTo(0, 1);
    expect(bounds.maxX).toBeCloseTo(50, 1);
    const hasCurve = result.path.some((sp) =>
      sp.points.some((p) => p.inX !== null || p.outX !== null),
    );
    expect(hasCurve).toBe(true);
  });

  it('divides two overlapping rectangles into pieces', () => {
    const pieces = dividePathData(
      { path: createRectPath(0, 0, 100, 100), fillRule: 'nonzero' },
      { path: createRectPath(50, 0, 100, 100), fillRule: 'nonzero' },
    );
    expect(pieces.length).toBeGreaterThanOrEqual(2);
    // Division splits the bottom path into disjoint pieces; their areas sum to the bottom path area.
    const totalArea = pieces.reduce((sum, p) => sum + pathAreaAbs(p.path), 0);
    expect(totalArea).toBeCloseTo(10000, 1);
  });
});

describe('stroke to path', () => {
  it('expands a closed rectangle stroke into an outer and inner contour', () => {
    const rect = createRectPath(0, 0, 100, 100);
    const outline = strokePathToPathData(rect, {
      width: 20,
      join: 'miter',
      cap: 'butt',
    });
    expect(outline.length).toBeGreaterThanOrEqual(2);
    const bounds = getPathBounds(outline)!;
    expect(bounds.minX).toBeCloseTo(-10, 1);
    expect(bounds.maxX).toBeCloseTo(110, 1);
    expect(bounds.minY).toBeCloseTo(-10, 1);
    expect(bounds.maxY).toBeCloseTo(110, 1);
    // Outer ring only: hole in the middle is not filled under even-odd.
    expect(pointInPathData(outline, { x: 50, y: 50 }, 'evenodd')).toBe(false);
    expect(pointInPathData(outline, { x: 2, y: 50 }, 'evenodd')).toBe(true);
  });

  it('expands an open line with butt and round caps differently', () => {
    const line = parsePathD('M 0 0 L 100 0');
    const butt = strokePathToPathData(line, { width: 20, join: 'round', cap: 'butt' });
    const round = strokePathToPathData(line, { width: 20, join: 'round', cap: 'round' });
    const buttBounds = getPathBounds(butt)!;
    const roundBounds = getPathBounds(round)!;
    expect(buttBounds.minX).toBeCloseTo(0, 1);
    expect(buttBounds.maxX).toBeCloseTo(100, 1);
    expect(roundBounds.minX).toBeCloseTo(-10, 1);
    expect(roundBounds.maxX).toBeCloseTo(110, 1);
    expect(roundBounds.minY).toBeCloseTo(-10, 1);
    expect(roundBounds.maxY).toBeCloseTo(10, 1);
  });
});

describe('extrude between paths', () => {
  const a = createRectPath(0, 0, 40, 30);
  const b = createRectPath(100, 100, 40, 30);

  it('creates one line subpath per corresponding node in lines mode', () => {
    const result = extrudeBetweenPaths(a, b, { mode: 'lines' });
    expect(result).toHaveLength(4);
    expect(result.every((sp) => !sp.closed && sp.points.length === 2)).toBe(true);
    expect(result[0].points[0].x).toBe(0);
    expect(result[0].points[1].x).toBe(100);
  });

  it('creates four quad subpaths in polygons mode', () => {
    const result = extrudeBetweenPaths(a, b, { mode: 'polygons' });
    expect(result).toHaveLength(4);
    expect(result.every((sp) => sp.closed && sp.points.length === 4)).toBe(true);
  });

  it('creates one compound path with curve-following ribbons', () => {
    const curvedA = parsePathD('M 0 0 C 20 0 40 20 40 40');
    const curvedB = parsePathD('M 100 0 C 120 0 140 20 140 40');
    const result = extrudeBetweenPaths(curvedA, curvedB, { mode: 'curves' });
    expect(result).toHaveLength(1);
    expect(result[0].closed).toBe(true);
    expect(result[0].points).toHaveLength(4);
    expect(result[0].points[0].outX).toBe(20);
    // Reversed B segment starts with B's incoming handle.
    expect(result[0].points[2].outX).toBe(140);
    expect(result[0].points[2].outY).toBe(20);
  });

  it('ignores extra nodes on the longer path', () => {
    const long = parsePathD('M 0 0 L 10 0 L 20 0 L 30 0');
    const short = parsePathD('M 0 10 L 30 10');
    const result = extrudeBetweenPaths(long, short, { mode: 'curves' });
    expect(result).toHaveLength(1);
  });

  it('unions follow-curves patches into one clean silhouette path', () => {
    const a = parsePathD('M 0 0 C 10 0 20 10 30 0 C 40 -10 50 0 60 0');
    const b = parsePathD('M 0 40 C 10 40 20 50 30 40 C 40 30 50 40 60 40');
    const raw = extrudeBetweenPaths(a, b, { mode: 'curves' });
    expect(raw).toHaveLength(2);
    const cleaned = cleanExtrudePath(raw);
    expect(cleaned.path).toHaveLength(1);
    expect(cleaned.path[0].closed).toBe(true);
    const rawBounds = getPathBounds(raw)!;
    const cleanBounds = getPathBounds(cleaned.path)!;
    expect(cleanBounds.minX).toBeCloseTo(rawBounds.minX, 1);
    expect(cleanBounds.maxX).toBeCloseTo(rawBounds.maxX, 1);
    expect(cleanBounds.minY).toBeCloseTo(rawBounds.minY, 1);
    expect(cleanBounds.maxY).toBeCloseTo(rawBounds.maxY, 1);
  });

  it('unions both source paths onto the extrusion silhouette', () => {
    const raw = extrudeBetweenPaths(a, b, { mode: 'curves' });
    const cleaned = cleanExtrudePath(raw);
    const united = unionExtrudeWithPaths(
      cleaned.path,
      cleaned.fillRule,
      a,
      'nonzero',
      b,
      'nonzero',
    );
    const bounds = getPathBounds(united.path)!;
    expect(bounds.minX).toBeCloseTo(0, 1);
    expect(bounds.minY).toBeCloseTo(0, 1);
    expect(bounds.maxX).toBeCloseTo(140, 1);
    expect(bounds.maxY).toBeCloseTo(130, 1);
    expect(pointInPathData(united.path, { x: 20, y: 15 }, united.fillRule)).toBe(true);
    expect(pointInPathData(united.path, { x: 60, y: 45 }, united.fillRule)).toBe(true);
    expect(pointInPathData(united.path, { x: 120, y: 115 }, united.fillRule)).toBe(true);
  });

  it('keeps the larger path, breaking size ties towards the higher path', () => {
    const small = createRectPath(0, 0, 10, 10);
    const large = createRectPath(0, 0, 20, 20);
    expect(chooseExtrudeKeepPath([small, large])).toEqual({ keepIndex: 1, dropIndex: 0 });
    expect(chooseExtrudeKeepPath([large, small])).toEqual({ keepIndex: 0, dropIndex: 1 });

    const higher = createRectPath(0, 0, 20, 20);
    const lower = createRectPath(0, 30, 20, 20);
    expect(chooseExtrudeKeepPath([lower, higher])).toEqual({ keepIndex: 1, dropIndex: 0 });
    expect(chooseExtrudeKeepPath([higher, lower])).toEqual({ keepIndex: 0, dropIndex: 1 });
  });
});

describe('warp tools', () => {
  it('returns approximately the same geometry for an identity envelope grid', () => {
    const path = createEllipsePath(50, 50, 40, 25);
    const bounds = getPathBounds(path)!;
    const grid = createEnvelopeGrid(bounds, 4, 4);
    const warped = warpPathDataWithEnvelope(path, bounds, grid, 0.1, 0.01);
    const wb = getPathBounds(warped)!;
    expect(wb.minX).toBeCloseTo(bounds.minX, 1);
    expect(wb.maxX).toBeCloseTo(bounds.maxX, 1);
    expect(wb.minY).toBeCloseTo(bounds.minY, 1);
    expect(wb.maxY).toBeCloseTo(bounds.maxY, 1);
  });

  it('moves the geometry when an envelope control point moves', () => {
    const path = createRectPath(0, 0, 100, 100);
    const bounds = getPathBounds(path)!;
    const grid = createEnvelopeGrid(bounds, 4, 4);
    grid[2][3] = { x: grid[2][3].x + 30, y: grid[2][3].y };
    const warped = warpPathDataWithEnvelope(path, bounds, grid, 0.1, 0.01);
    const wb = getPathBounds(warped)!;
    expect(wb.minX).toBeCloseTo(0, 1);
    expect(wb.maxX).toBeGreaterThan(110);
  });

  it('maps corners with perspective and is identity for the original bounding quad', () => {
    const path = createRectPath(0, 0, 100, 100);
    const bounds = getPathBounds(path)!;
    const quad = createPerspectiveQuad(bounds);
    const warped = warpPathDataWithPerspective(path, bounds, quad, 0.1, 0.01);
    const wb = getPathBounds(warped)!;
    expect(wb.minX).toBeCloseTo(0, 1);
    expect(wb.maxX).toBeCloseTo(100, 1);
    expect(wb.minY).toBeCloseTo(0, 1);
    expect(wb.maxY).toBeCloseTo(100, 1);

    const movedQuad = [
      { x: 10, y: 0 },
      { x: 90, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ];
    const warped2 = warpPathDataWithPerspective(path, bounds, movedQuad, 0.1, 0.01);
    const wb2 = getPathBounds(warped2)!;
    expect(wb2.minX).toBeCloseTo(0, 1);
    expect(wb2.maxX).toBeCloseTo(100, 1);
    expect(wb2.maxY - wb2.minY).toBeGreaterThan(90);
  });

  it('only curves the envelope side whose control point is moved', () => {
    const path = createRectPath(0, 0, 100, 100);
    const bounds = getPathBounds(path)!;
    const sides = createEnvelopeSides(bounds);
    const baseMapper = createEnvelopeSideMapper(sides);
    const baselineRight = baseMapper(1, 0.5);
    const baselineBottom = baseMapper(0.5, 1);
    const baselineLeft = baseMapper(0, 0.5);

    setEnvelopeSideThroughPoint(sides, 'top', 0.5, { x: 50, y: -30 });
    expect(evaluateEnvelopeSide(sides, 'top', 0.5).y).toBeCloseTo(-30, 6);

    const mapper = createEnvelopeSideMapper(sides);
    expect(mapper(0.5, 0).y).toBeCloseTo(-30, 6);
    expect(mapper(1, 0.5).x).toBeCloseTo(baselineRight.x, 6);
    expect(mapper(1, 0.5).y).toBeCloseTo(baselineRight.y, 6);
    expect(mapper(0.5, 1).y).toBeCloseTo(baselineBottom.y, 6);
    expect(mapper(0, 0.5).x).toBeCloseTo(baselineLeft.x, 6);
    expect(mapper(0, 0.5).y).toBeCloseTo(baselineLeft.y, 6);

    const warped = warpPathDataWithEnvelopeSides(path, bounds, sides, 0.1, 0.01);
    const wb = getPathBounds(warped)!;
    expect(wb.minY).toBeLessThan(-20);
    expect(wb.maxY).toBeCloseTo(100, 1);
    expect(wb.minX).toBeCloseTo(0, 1);
    expect(wb.maxX).toBeCloseTo(100, 1);
  });
});

describe('radial glow math', () => {
  it('computes euclidean distances to the nearest source pixel', () => {
    const w = 5;
    const h = 5;
    const feature = new Uint8Array(w * h);
    feature[2 * w + 2] = 1;
    const field = euclideanDistanceField(feature, w, h);
    expect(field[2 * w + 2]).toBe(0);
    expect(field[2 * w + 3]).toBeCloseTo(1, 5);
    expect(field[2 * w + 4]).toBeCloseTo(2, 5);
    expect(field[4 * w + 2]).toBeCloseTo(2, 5);
  });

  it('interpolates corresponding path nodes and curve handles', () => {
    const start = createRectPath(0, 0, 10, 10);
    const end = createRectPath(10, 20, 30, 40);
    const mid = interpolatePathData(start, end, 0.5);
    const b = getPathBounds(mid)!;
    expect(b.minX).toBeCloseTo(5, 6);
    expect(b.maxX).toBeCloseTo(25, 6);
    expect(b.minY).toBeCloseTo(10, 6);
    expect(b.maxY).toBeCloseTo(35, 6);
    expect(mid[0].points[0].x).toBeCloseTo(5, 6);
    expect(mid[0].points[0].y).toBeCloseTo(10, 6);
    expect(mid[0].points[2].x).toBeCloseTo(25, 6);
    expect(mid[0].points[2].y).toBeCloseTo(35, 6);

    const ellipseStart = createEllipsePath(0, 0, 5, 5);
    const ellipseEnd = createEllipsePath(0, 0, 15, 15);
    const ellipseMid = interpolatePathData(ellipseStart, ellipseEnd, 0.5);
    const rightPoint = ellipseMid[0].points[0];
    expect(rightPoint.x).toBeCloseTo(10, 6);
    expect(rightPoint.outX).toBeCloseTo(10, 6);
    expect(rightPoint.outY).toBeCloseTo(-(5 + 15) * 0.5 * 0.5522847498307936, 6);
  });

  it('zooms a mismatched outer boundary by bounds', () => {
    const start = createRectPath(0, 0, 10, 10);
    const end = parsePathD('M 10 10 L 40 10 L 25 40 Z');
    const mid = interpolatePathData(start, end, 0.5);
    const b = getPathBounds(mid)!;
    expect(b.minX).toBeCloseTo(5, 6);
    expect(b.maxX).toBeCloseTo(25, 6);
    expect(b.minY).toBeCloseTo(5, 6);
    expect(b.maxY).toBeCloseTo(25, 6);
  });

  it('composites overlapping copies by maximum opacity instead of stacking', () => {
    const target = new Float32Array(4);
    const opaque = new Uint8ClampedArray([
      255, 255, 255, 255,
      255, 255, 255, 255,
    ]);
    accumulateMaxCopy(target, 4, 1, opaque, 2, 1, 0, 0, 0.8);
    accumulateMaxCopy(target, 4, 1, opaque, 2, 1, 1, 0, 0.4);
    expect(target[0]).toBeCloseTo(0.8, 6);
    expect(target[1]).toBeCloseTo(0.8, 6);
    expect(target[2]).toBeCloseTo(0.4, 6);

    const halfCoverage = new Uint8ClampedArray([255, 255, 255, 128]);
    accumulateMaxCopy(target, 4, 1, halfCoverage, 1, 1, 2, 0, 0.8);
    expect(target[2]).toBeCloseTo(0.8 * (128 / 255), 6);
  });

  it('chooses enough copies to cover every 8-bit alpha step', () => {
    expect(glowCopyCount(0)).toBe(0);
    expect(glowCopyCount(0.01)).toBe(3);
    expect(glowCopyCount(0.5)).toBe(128);
    expect(glowCopyCount(0.85)).toBe(217);
    expect(glowCopyCount(1)).toBe(255);
  });
});

describe('path helpers used by operations', () => {
  it('serializes and flattens a path for hit testing', () => {
    const path = parsePathD('M 0 0 L 10 0 L 10 10 L 0 10 Z');
    const flat = flattenPathData(path, 0.1);
    expect(flat).toHaveLength(1);
    expect(flat[0].points).toHaveLength(4);
    expect(flat[0].closed).toBe(true);
    expect(pathToD(path)).toContain('Z');
  });
});
