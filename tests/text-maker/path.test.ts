import { describe, expect, it } from 'vitest';
import {
  createEllipsePath,
  createPolygonPath,
  createRectPath,
  getPathBounds,
  insertPointOnSegment,
  nearestPointOnPath,
  parsePathD,
  pathToD,
  pointInPathData,
  removePathNodes,
  splitPathAtNodes,
  transformPathData,
} from '../../src/3d-text-maker/geometry/path';
import { identity, multiply, rotate, translate } from '../../src/3d-text-maker/geometry/matrix';

describe('path model', () => {
  it('round-trips lines, cubics and closed subpaths through SVG path data', () => {
    const d =
      'M 10 10 L 50 10 C 60 10 90 20 90 50 C 90 70 70 90 50 90 Q 30 90 20 70 Z M 0 0 L 5 5';
    const parsed = parsePathD(d);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].closed).toBe(true);
    expect(parsed[0].points).toHaveLength(5);
    expect(parsed[0].points[1].outX).toBe(60);
    expect(parsed[0].points[2].inX).toBe(90);
    expect(parsed[1].closed).toBe(false);

    const reparsed = parsePathD(pathToD(parsed));
    expect(reparsed).toHaveLength(2);
    expect(reparsed[0].closed).toBe(true);
    expect(reparsed[0].points).toHaveLength(5);
    expect(reparsed[0].points[1].outX).toBeCloseTo(60, 4);
    expect(reparsed[0].points[3].inX).toBeCloseTo(70, 4);
    const b1 = getPathBounds(parsed)!;
    const b2 = getPathBounds(reparsed)!;
    expect(b2.minX).toBeCloseTo(b1.minX, 3);
    expect(b2.maxY).toBeCloseTo(b1.maxY, 3);
  });

  it('expands SVG arcs into cubic curves', () => {
    const path = parsePathD('M 0 50 A 50 50 0 0 1 100 50');
    expect(path).toHaveLength(1);
    expect(path[0].points.length).toBeGreaterThanOrEqual(2);
    const bounds = getPathBounds(path)!;
    expect(bounds.minX).toBeCloseTo(0, 2);
    expect(bounds.maxX).toBeCloseTo(100, 2);
    expect(bounds.minY).toBeCloseTo(0, 1);
  });

  it('transforms anchors and bezier handles together', () => {
    const path = createRectPath(0, 0, 100, 50);
    const rotated = transformPathData(path, multiply(translate(10, 20), rotate(Math.PI / 2)));
    const bounds = getPathBounds(rotated)!;
    expect(bounds.minX).toBeCloseTo(-40, 5);
    expect(bounds.maxX).toBeCloseTo(10, 5);
    expect(bounds.minY).toBeCloseTo(20, 5);
    expect(bounds.maxY).toBeCloseTo(120, 5);
  });

  it('creates ellipses with bezier handles whose bounds match rx/ry', () => {
    const path = createEllipsePath(100, 100, 40, 20);
    const bounds = getPathBounds(path)!;
    expect(bounds.minX).toBeCloseTo(60, 1);
    expect(bounds.maxX).toBeCloseTo(140, 1);
    expect(bounds.minY).toBeCloseTo(80, 1);
    expect(bounds.maxY).toBeCloseTo(120, 1);
    expect(pointInPathData(path, { x: 100, y: 100 })).toBe(true);
    expect(pointInPathData(path, { x: 141, y: 100 })).toBe(false);
  });

  it('creates polygons with the requested number of sides', () => {
    const hex = createPolygonPath(0, 0, 10, 6);
    expect(hex[0].points).toHaveLength(6);
    const bounds = getPathBounds(hex)!;
    // Default rotation points one vertex up, so the height is 2r and the width is sqrt(3)r.
    expect(bounds.maxY - bounds.minY).toBeCloseTo(20, 1);
    expect(bounds.maxX - bounds.minX).toBeCloseTo(17.3205, 1);
  });

  it('inserts a node on a cubic segment without changing the curve shape', () => {
    const path = parsePathD('M 0 0 C 0 50 100 50 100 0');
    const inserted = insertPointOnSegment(path, 0, 0, 0.5);
    const sp = inserted[0];
    expect(sp.points).toHaveLength(3);
    const mid = sp.points[1];
    expect(mid.x).toBeCloseTo(50, 5);
    expect(mid.y).toBeCloseTo(37.5, 5);
    expect(mid.inX).not.toBeNull();
    expect(mid.outX).not.toBeNull();
    // New cubic pieces should stay around the original midpoint.
    expect(sp.points[0].outY).toBeCloseTo(25, 5);
    expect(sp.points[2].inY).toBeCloseTo(50, 5);
  });

  it('finds the nearest location on a path', () => {
    const path = createRectPath(0, 0, 100, 100);
    const nearest = nearestPointOnPath(path, { x: 50, y: 105 })!;
    expect(nearest.subpathIndex).toBe(0);
    expect(nearest.distance).toBeCloseTo(5, 1);
    expect(nearest.point.x).toBeCloseTo(50, 1);
    expect(nearest.point.y).toBeCloseTo(100, 1);
  });

  it('splits a closed path at two selected nodes into two open subpaths', () => {
    const square = createRectPath(0, 0, 10, 10);
    const pieces = splitPathAtNodes(square, new Set(['0:0', '0:2']));
    expect(pieces).toHaveLength(2);
    expect(pieces[0]).toHaveLength(1);
    expect(pieces[0][0].closed).toBe(false);
    expect(pieces[0][0].points).toHaveLength(3);
    expect(pieces[1][0].points).toHaveLength(3);
    expect(pieces[0][0].points[0].x).toBe(0);
    expect(pieces[1][0].points[0].x).toBe(10);
  });

  it('splits an open path at an internal node into two pieces', () => {
    const line = parsePathD('M 0 0 L 50 0 L 100 0');
    const pieces = splitPathAtNodes(line, new Set(['0:1']));
    expect(pieces).toHaveLength(2);
    expect(pieces[0][0].points).toHaveLength(2);
    expect(pieces[1][0].points).toHaveLength(2);
    expect(pieces[0][0].points[1].x).toBe(50);
    expect(pieces[1][0].points[0].x).toBe(50);
  });

  it('reconnects remaining anchors when deleting nodes', () => {
    const path = parsePathD('M 0 0 L 50 0 L 100 0');
    const removed = removePathNodes(path, new Set(['0:1']));
    expect(removed[0].points).toHaveLength(2);
    expect(removed[0].points[0].x).toBe(0);
    expect(removed[0].points[1].x).toBe(100);
  });

  it('handles identity transforms without changing geometry', () => {
    const path = createRectPath(1, 2, 3, 4);
    expect(JSON.stringify(transformPathData(path, identity()))).toBe(JSON.stringify(path));
  });
});
