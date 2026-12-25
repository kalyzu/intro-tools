import type { PathData, SubPath } from '../model';
import { booleanPathData } from './boolean';
import { copyPoint, getPathBounds, makePoint, pathAreaAbs, splitSubpaths } from './path';

export type ExtrudeMode = 'lines' | 'polygons' | 'curves';

export interface ExtrudeOptions {
  mode: ExtrudeMode;
}

function segmentCount(sp: SubPath): number {
  const n = sp.points.length;
  if (n < 2) return 0;
  return sp.closed ? n : n - 1;
}

/**
 * Inkscape's "Extrude Between Two Paths" extension:
 * - lines: one line subpath between every corresponding node
 * - polygons: a quad between every corresponding adjacent node pair
 * - curves: each quad's sides copy the two path segments ("follow curves")
 *
 * All modes produce one compound PathData (one SVG path object).
 */
export function extrudeBetweenPaths(
  start: PathData,
  end: PathData,
  options: ExtrudeOptions = { mode: 'curves' },
): PathData {
  const result: PathData = [];
  const subCount = Math.min(start.length, end.length);
  if (options.mode === 'lines') {
    for (let s = 0; s < subCount; s += 1) {
      const a = start[s];
      const b = end[s];
      const count = Math.min(a.points.length, b.points.length);
      for (let i = 0; i < count; i += 1) {
        const pa = a.points[i];
        const pb = b.points[i];
        result.push({
          closed: false,
          points: [makePoint(pa.x, pa.y), makePoint(pb.x, pb.y)],
        });
      }
    }
    return result;
  }

  for (let s = 0; s < subCount; s += 1) {
    const a = start[s];
    const b = end[s];
    const nA = a.points.length;
    const nB = b.points.length;
    const segA = segmentCount(a);
    const segB = segmentCount(b);
    const count = Math.min(segA, segB);
    for (let i = 0; i < count; i += 1) {
      const a0 = a.points[i];
      const a1 = a.points[(i + 1) % nA];
      const b0 = b.points[i];
      const b1 = b.points[(i + 1) % nB];
      if (options.mode === 'polygons') {
        result.push({
          closed: true,
          points: [
            makePoint(a0.x, a0.y),
            makePoint(b0.x, b0.y),
            makePoint(b1.x, b1.y),
            makePoint(a1.x, a1.y),
          ],
        });
        continue;
      }
      // Follow curves: copy the A segment forward and the B segment backward,
      // then close with a line. This mirrors Inkscape's "snug" mode but puts
      // every patch in a single path object.
      const pA0 = copyPoint(a0);
      pA0.inX = null;
      pA0.inY = null;
      const pA1 = copyPoint(a1);
      pA1.outX = null;
      pA1.outY = null;
      const pB1 = copyPoint(b1);
      pB1.inX = null;
      pB1.inY = null;
      // Reverse B's segment: original incoming handle becomes outgoing handle.
      pB1.outX = b1.inX;
      pB1.outY = b1.inY;
      const pB0 = copyPoint(b0);
      pB0.outX = null;
      pB0.outY = null;
      // Original outgoing handle becomes incoming handle when reversed.
      pB0.inX = b0.outX;
      pB0.inY = b0.outY;
      result.push({
        closed: true,
        points: [pA0, pA1, pB1, pB0],
      });
    }
  }
  return result;
}

/**
 * Splits the per-segment ribbon patches into separate paths and unions them
 * so the result is one clean silhouette instead of overlapping quads.
 */
export function cleanExtrudePath(path: PathData): {
  path: PathData;
  fillRule: 'nonzero' | 'evenodd';
} {
  if (path.length <= 1) return { path, fillRule: 'nonzero' };
  const pieces = splitSubpaths(path).map((sub) => ({
    path: sub,
    fillRule: 'nonzero' as const,
  }));
  const unioned = booleanPathData(pieces, 'union');
  if (unioned && unioned.path.length > 0) return unioned;
  return { path, fillRule: 'nonzero' };
}

/**
 * Unions copies of both source paths onto a closed extrusion so the body and
 * its end caps become a single silhouette.
 */
export function unionExtrudeWithPaths(
  extrusion: PathData,
  extrusionFillRule: 'nonzero' | 'evenodd',
  startPath: PathData,
  startFillRule: 'nonzero' | 'evenodd',
  endPath: PathData,
  endFillRule: 'nonzero' | 'evenodd',
): { path: PathData; fillRule: 'nonzero' | 'evenodd' } {
  const unioned = booleanPathData(
    [
      { path: extrusion, fillRule: extrusionFillRule },
      { path: startPath, fillRule: startFillRule },
      { path: endPath, fillRule: endFillRule },
    ],
    'union',
  );
  if (unioned && unioned.path.length > 0) return unioned;
  return { path: extrusion, fillRule: extrusionFillRule };
}

/**
 * Picks the larger of the two extrude source paths; equal-size paths fall back
 * to the higher one (smaller y in screen coordinates).
 */
export function chooseExtrudeKeepPath(paths: [PathData, PathData]): {
  keepIndex: 0 | 1;
  dropIndex: 0 | 1;
} {
  const areas = [pathAreaAbs(paths[0]), pathAreaAbs(paths[1])];
  if (Math.abs(areas[0] - areas[1]) > 1e-9) {
    return areas[0] > areas[1]
      ? { keepIndex: 0, dropIndex: 1 }
      : { keepIndex: 1, dropIndex: 0 };
  }
  const centerY = paths.map((path) => {
    const bounds = getPathBounds(path);
    return bounds ? (bounds.minY + bounds.maxY) / 2 : 0;
  });
  return centerY[0] <= centerY[1]
    ? { keepIndex: 0, dropIndex: 1 }
    : { keepIndex: 1, dropIndex: 0 };
}
