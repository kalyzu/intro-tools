import ClipperLib from 'clipper-lib';
import type { PathData, StrokeCap, StrokeJoin } from '../model';
import { flattenPathData, makePoint } from './path';

export interface StrokeToPathOptions {
  width: number;
  join: StrokeJoin;
  cap: StrokeCap;
  tolerance?: number;
}

function joinType(join: StrokeJoin): number {
  if (join === 'round') return ClipperLib.JoinType.jtRound;
  if (join === 'bevel') return ClipperLib.JoinType.jtSquare;
  return ClipperLib.JoinType.jtMiter;
}

function capType(cap: StrokeCap): number {
  if (cap === 'round') return ClipperLib.EndType.etOpenRound;
  if (cap === 'square') return ClipperLib.EndType.etOpenSquare;
  return ClipperLib.EndType.etOpenButt;
}

/**
 * Converts a path stroke into a filled outline path using contour offsetting.
 * Curves are flattened to a fine tolerance before offsetting, then returned as
 * line-only subpaths intended to be filled with the even-odd rule.
 */
export function strokePathToPathData(path: PathData, options: StrokeToPathOptions): PathData {
  if (options.width <= 0) return [];
  const flat = flattenPathData(path, options.tolerance ?? 0.15);
  if (flat.length === 0) return [];

  let maxCoord = 1;
  for (const poly of flat) {
    for (const p of poly.points) {
      maxCoord = Math.max(maxCoord, Math.abs(p.x), Math.abs(p.y));
    }
  }
  maxCoord += options.width;
  const scale = Math.max(1, Math.min(1000, 1e8 / maxCoord));
  const delta = (options.width / 2) * scale;

  const offset = new ClipperLib.ClipperOffset(4, 0.02 * scale);
  let added = false;
  for (const poly of flat) {
    if (poly.points.length < 2) continue;
    const clipperPath: ClipperLib.Path = poly.points.map((p) => ({
      X: Math.round(p.x * scale),
      Y: Math.round(p.y * scale),
    }));
    if (poly.closed) {
      offset.AddPath(clipperPath, joinType(options.join), ClipperLib.EndType.etClosedLine);
    } else {
      offset.AddPath(clipperPath, joinType(options.join), capType(options.cap));
    }
    added = true;
  }
  if (!added) return [];

  const solution: ClipperLib.Paths = [];
  try {
    offset.Execute(solution, delta);
  } catch (err) {
    console.error('Stroke to path failed', err);
    return [];
  }

  const result: PathData = [];
  for (const raw of solution) {
    const pts = raw.map((p) => ({ x: p.X / scale, y: p.Y / scale }));
    if (pts.length > 1) {
      const first = pts[0];
      const last = pts[pts.length - 1];
      if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-9) {
        pts.pop();
      }
    }
    if (pts.length < 2) continue;
    result.push({
      closed: true,
      points: pts.map((p) => makePoint(p.x, p.y)),
    });
  }
  return result;
}
