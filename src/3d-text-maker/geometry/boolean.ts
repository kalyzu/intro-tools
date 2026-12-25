import paper from 'paper/dist/paper-core';
import type { PathData, PathPoint, SubPath } from '../model';
import { makePoint } from './path';

export type BooleanOperation = 'union' | 'difference' | 'intersection' | 'exclusion';

export interface BooleanInput {
  path: PathData;
  fillRule: 'nonzero' | 'evenodd';
}

export interface BooleanResult {
  path: PathData;
  fillRule: 'nonzero' | 'evenodd';
}

let paperInitialized = false;

function ensurePaper(): void {
  if (!paperInitialized) {
    paper.setup(new paper.Size(1, 1));
    paperInitialized = true;
  }
}

function pathDataToPaper(path: PathData, fillRule: 'nonzero' | 'evenodd'): paper.PathItem | null {
  const children: paper.Path[] = [];
  for (const sp of path) {
    if (sp.points.length < 2) continue;
    const paperPath = new paper.Path();
    paperPath.closed = sp.closed;
    for (const p of sp.points) {
      const point = new paper.Point(p.x, p.y);
      const handleIn =
        p.inX !== null && p.inY !== null
          ? new paper.Point(p.inX - p.x, p.inY - p.y)
          : new paper.Point(0, 0);
      const handleOut =
        p.outX !== null && p.outY !== null
          ? new paper.Point(p.outX - p.x, p.outY - p.y)
          : new paper.Point(0, 0);
      paperPath.add(new paper.Segment(point, handleIn, handleOut));
    }
    children.push(paperPath);
  }
  if (children.length === 0) return null;
  let item: paper.PathItem;
  if (children.length === 1) {
    item = children[0];
  } else {
    item = new paper.CompoundPath({ children });
  }
  item.fillRule = fillRule;
  return item;
}

function paperPathToSubPath(p: paper.Path): SubPath | null {
  if (p.segments.length === 0) return null;
  const points: PathPoint[] = p.segments.map((seg) => {
    const hasIn = Math.abs(seg.handleIn.x) > 1e-9 || Math.abs(seg.handleIn.y) > 1e-9;
    return makePoint(
      seg.point.x,
      seg.point.y,
      hasIn
        ? { inX: seg.point.x + seg.handleIn.x, inY: seg.point.y + seg.handleIn.y }
        : {},
    );
  });
  for (let i = 0; i < p.segments.length; i += 1) {
    const seg = p.segments[i];
    const hasOut = Math.abs(seg.handleOut.x) > 1e-9 || Math.abs(seg.handleOut.y) > 1e-9;
    if (hasOut) {
      points[i].outX = seg.point.x + seg.handleOut.x;
      points[i].outY = seg.point.y + seg.handleOut.y;
    }
  }
  return { closed: p.closed, points };
}

function collectPaperPaths(item: paper.PathItem): paper.Path[] {
  if (item instanceof paper.CompoundPath) {
    const out: paper.Path[] = [];
    for (const child of item.children) {
      if (child instanceof paper.Path) out.push(child);
      else if (child instanceof paper.CompoundPath) out.push(...collectPaperPaths(child));
    }
    return out;
  }
  if (item instanceof paper.Path) return [item];
  return [];
}

function paperItemToPathData(item: paper.PathItem): PathData {
  const paths = collectPaperPaths(item);
  const out: PathData = [];
  for (const p of paths) {
    const sub = paperPathToSubPath(p);
    if (sub && sub.points.length >= 2) out.push(sub);
  }
  return out;
}

export function booleanPathData(
  inputs: BooleanInput[],
  operation: BooleanOperation,
): BooleanResult | null {
  if (inputs.length < 2) return null;
  ensurePaper();
  const paperItems: paper.PathItem[] = [];
  for (const input of inputs) {
    const item = pathDataToPaper(input.path, input.fillRule);
    if (!item) continue;
    paperItems.push(item);
  }
  if (paperItems.length < 2) {
    for (const item of paperItems) item.remove();
    return null;
  }
  const base = paperItems[0];
  const rest = paperItems.slice(1);
  let result: paper.PathItem | null = null;
  try {
    if (operation === 'union') {
      result = base.unite(rest, { insert: false });
    } else if (operation === 'difference') {
      result = base.subtract(rest, { insert: false });
    } else if (operation === 'intersection') {
      result = base.intersect(rest, { insert: false });
    } else {
      result = base.exclude(rest, { insert: false });
    }
  } catch (err) {
    console.error('Boolean operation failed', err);
    result = null;
  }
  let converted: BooleanResult | null = null;
  if (result) {
    const path = paperItemToPathData(result);
    if (path.length > 0) {
      converted = {
        path,
        fillRule: result.fillRule === 'evenodd' ? 'evenodd' : 'nonzero',
      };
    }
    result.remove();
  }
  for (const item of paperItems) {
    item.remove();
  }
  return converted;
}

export function dividePathData(
  baseInput: BooleanInput,
  cutterInput: BooleanInput,
): BooleanResult[] {
  ensurePaper();
  const base = pathDataToPaper(baseInput.path, baseInput.fillRule);
  const cutter = pathDataToPaper(cutterInput.path, cutterInput.fillRule);
  if (!base || !cutter) {
    base?.remove();
    cutter?.remove();
    return [];
  }
  let results: BooleanResult[] = [];
  try {
    const group = base.divide(cutter, { insert: false });
    if (group instanceof paper.CompoundPath) {
      for (const child of group.children) {
        if (!(child instanceof paper.Path)) continue;
        const sub = paperPathToSubPath(child);
        if (sub && sub.points.length >= 2) {
          results.push({
            path: [sub],
            fillRule: group.fillRule === 'evenodd' ? 'evenodd' : 'nonzero',
          });
        }
      }
    } else if (group instanceof paper.Group) {
      for (const child of group.children) {
        if (child instanceof paper.PathItem) {
          const path = paperItemToPathData(child);
          if (path.length > 0) {
            results.push({
              path,
              fillRule: child.fillRule === 'evenodd' ? 'evenodd' : 'nonzero',
            });
          }
        }
      }
    } else if (group instanceof paper.PathItem) {
      const path = paperItemToPathData(group);
      if (path.length > 0) {
        results.push({
          path,
          fillRule: group.fillRule === 'evenodd' ? 'evenodd' : 'nonzero',
        });
      }
    }
    group.remove();
  } catch (err) {
    console.error('Divide operation failed', err);
    results = [];
  }
  base.remove();
  cutter.remove();
  return results;
}
