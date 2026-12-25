import type { PathData } from '../model';
import type { Bounds, Point } from './matrix';
import {
  flattenPathData,
  polylinesToPathData,
  simplifyFlatPath,
  type FlatSubpath,
} from './path';

export type EnvelopeGrid = Point[][]; // grid[row][col], row = v, col = u

export type EnvelopeSideName = 'top' | 'right' | 'bottom' | 'left';

/**
 * Envelope made of four independent quadratic side curves. Corners stay at
 * the bounding-box corners; each side has one control point that bends only
 * that side (top: TL→TR, right: TR→BR, bottom: BL→BR, left: TL→BL).
 */
export interface EnvelopeSides {
  tl: Point;
  tr: Point;
  br: Point;
  bl: Point;
  top: Point;
  right: Point;
  bottom: Point;
  left: Point;
}

function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

export function createEnvelopeSides(bounds: Bounds): EnvelopeSides {
  const tl = { x: bounds.minX, y: bounds.minY };
  const tr = { x: bounds.maxX, y: bounds.minY };
  const br = { x: bounds.maxX, y: bounds.maxY };
  const bl = { x: bounds.minX, y: bounds.maxY };
  return {
    tl,
    tr,
    br,
    bl,
    top: midpoint(tl, tr),
    right: midpoint(tr, br),
    bottom: midpoint(bl, br),
    left: midpoint(tl, bl),
  };
}

function sideGeometry(
  sides: EnvelopeSides,
  side: EnvelopeSideName,
): { p0: Point; control: Point; p1: Point } {
  switch (side) {
    case 'top':
      return { p0: sides.tl, control: sides.top, p1: sides.tr };
    case 'right':
      return { p0: sides.tr, control: sides.right, p1: sides.br };
    case 'bottom':
      return { p0: sides.bl, control: sides.bottom, p1: sides.br };
    case 'left':
      return { p0: sides.tl, control: sides.left, p1: sides.bl };
  }
}

function quadraticAt(p0: Point, control: Point, p1: Point, t: number): Point {
  const mt = 1 - t;
  return {
    x: mt * mt * p0.x + 2 * mt * t * control.x + t * t * p1.x,
    y: mt * mt * p0.y + 2 * mt * t * control.y + t * t * p1.y,
  };
}

export function evaluateEnvelopeSide(
  sides: EnvelopeSides,
  side: EnvelopeSideName,
  t: number,
): Point {
  const { p0, control, p1 } = sideGeometry(sides, side);
  return quadraticAt(p0, control, p1, t);
}

/**
 * Changes a side's control point so the quadratic curve passes through
 * `target` at parameter `t`. Only that side's control point is modified.
 */
export function setEnvelopeSideThroughPoint(
  sides: EnvelopeSides,
  side: EnvelopeSideName,
  t: number,
  target: Point,
): void {
  const clamped = Math.max(0.05, Math.min(0.95, t));
  const { p0, p1 } = sideGeometry(sides, side);
  const mt = 1 - clamped;
  const weight = 2 * clamped * mt;
  const control = {
    x: (target.x - mt * mt * p0.x - clamped * clamped * p1.x) / weight,
    y: (target.y - mt * mt * p0.y - clamped * clamped * p1.y) / weight,
  };
  switch (side) {
    case 'top':
      sides.top = control;
      break;
    case 'right':
      sides.right = control;
      break;
    case 'bottom':
      sides.bottom = control;
      break;
    case 'left':
      sides.left = control;
      break;
  }
}

/** Coons patch mapper whose boundary curves are the four envelope sides. */
export function createEnvelopeSideMapper(sides: EnvelopeSides): (u: number, v: number) => Point {
  return (u: number, v: number): Point => {
    const cu = Math.max(0, Math.min(1, u));
    const cv = Math.max(0, Math.min(1, v));
    const top = evaluateEnvelopeSide(sides, 'top', cu);
    const bottom = evaluateEnvelopeSide(sides, 'bottom', cu);
    const left = evaluateEnvelopeSide(sides, 'left', cv);
    const right = evaluateEnvelopeSide(sides, 'right', cv);
    const bilinearX =
      (1 - cu) * (1 - cv) * sides.tl.x +
      cu * (1 - cv) * sides.tr.x +
      cu * cv * sides.br.x +
      (1 - cu) * cv * sides.bl.x;
    const bilinearY =
      (1 - cu) * (1 - cv) * sides.tl.y +
      cu * (1 - cv) * sides.tr.y +
      cu * cv * sides.br.y +
      (1 - cu) * cv * sides.bl.y;
    return {
      x: (1 - cv) * top.x + cv * bottom.x + (1 - cu) * left.x + cu * right.x - bilinearX,
      y: (1 - cv) * top.y + cv * bottom.y + (1 - cu) * left.y + cu * right.y - bilinearY,
    };
  };
}

export function createEnvelopeGrid(bounds: Bounds, cols = 4, rows = 4): EnvelopeGrid {
  const grid: EnvelopeGrid = [];
  const width = bounds.maxX - bounds.minX;
  const height = bounds.maxY - bounds.minY;
  for (let r = 0; r < rows; r += 1) {
    const row: Point[] = [];
    const v = rows === 1 ? 0 : r / (rows - 1);
    for (let c = 0; c < cols; c += 1) {
      const u = cols === 1 ? 0 : c / (cols - 1);
      row.push({ x: bounds.minX + u * width, y: bounds.minY + v * height });
    }
    grid.push(row);
  }
  return grid;
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

function sampleCatmullRom(points: Point[], t: number): Point {
  const n = points.length;
  if (n === 0) return { x: 0, y: 0 };
  if (n === 1) return { x: points[0].x, y: points[0].y };
  const clampedT = Math.max(0, Math.min(n - 1, t));
  const i = Math.min(Math.floor(clampedT), n - 2);
  const f = clampedT - i;
  const p0 = points[Math.max(0, i - 1)];
  const p1 = points[i];
  const p2 = points[i + 1];
  const p3 = points[Math.min(n - 1, i + 2)];
  return {
    x: catmullRom(p0.x, p1.x, p2.x, p3.x, f),
    y: catmullRom(p0.y, p1.y, p2.y, p3.y, f),
  };
}

export function createEnvelopeMapper(grid: EnvelopeGrid): (u: number, v: number) => Point {
  const rows = grid.length;
  const cols = rows > 0 ? grid[0].length : 0;
  return (u: number, v: number): Point => {
    if (rows === 0 || cols === 0) return { x: 0, y: 0 };
    const tu = Math.max(0, Math.min(1, u)) * (cols - 1);
    const tv = Math.max(0, Math.min(1, v)) * (rows - 1);
    const rowSamples: Point[] = [];
    for (let r = 0; r < rows; r += 1) {
      rowSamples.push(sampleCatmullRom(grid[r], tu));
    }
    return sampleCatmullRom(rowSamples, tv);
  };
}

export interface Homography {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  g: number;
  h: number;
}

/** Maps the unit square (0,0)-(1,1) to the quad q0=TL, q1=TR, q2=BR, q3=BL. */
export function createSquareToQuadHomography(quad: Point[]): Homography {
  const [q0, q1, q2, q3] = [
    quad[0] ?? { x: 0, y: 0 },
    quad[1] ?? { x: 1, y: 0 },
    quad[2] ?? { x: 1, y: 1 },
    quad[3] ?? { x: 0, y: 1 },
  ];
  const dx1 = q1.x - q2.x;
  const dx2 = q3.x - q2.x;
  const dx3 = q0.x - q1.x + q2.x - q3.x;
  const dy1 = q1.y - q2.y;
  const dy2 = q3.y - q2.y;
  const dy3 = q0.y - q1.y + q2.y - q3.y;
  if (Math.abs(dx3) < 1e-12 && Math.abs(dy3) < 1e-12) {
    return {
      a: q1.x - q0.x,
      b: q3.x - q0.x,
      c: q0.x,
      d: q1.y - q0.y,
      e: q3.y - q0.y,
      f: q0.y,
      g: 0,
      h: 0,
    };
  }
  const den = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(den) < 1e-12) {
    return {
      a: q1.x - q0.x,
      b: q3.x - q0.x,
      c: q0.x,
      d: q1.y - q0.y,
      e: q3.y - q0.y,
      f: q0.y,
      g: 0,
      h: 0,
    };
  }
  const g = (dx3 * dy2 - dx2 * dy3) / den;
  const h = (dx1 * dy3 - dx3 * dy1) / den;
  return {
    a: q1.x - q0.x + g * q1.x,
    b: q3.x - q0.x + h * q3.x,
    c: q0.x,
    d: q1.y - q0.y + g * q1.y,
    e: q3.y - q0.y + h * q3.y,
    f: q0.y,
    g,
    h,
  };
}

export function applyHomography(h: Homography, u: number, v: number): Point {
  const den = h.g * u + h.h * v + 1;
  if (Math.abs(den) < 1e-9) {
    return { x: h.a * u + h.b * v + h.c, y: h.d * u + h.e * v + h.f };
  }
  return {
    x: (h.a * u + h.b * v + h.c) / den,
    y: (h.d * u + h.e * v + h.f) / den,
  };
}

export function createQuadMapper(quad: Point[]): (u: number, v: number) => Point {
  const h = createSquareToQuadHomography(quad);
  return (u: number, v: number) => applyHomography(h, u, v);
}

function densifyPolyline(points: Point[], closed: boolean, maxSegment: number): Point[] {
  if (points.length < 2) return points;
  const out: Point[] = [];
  const edgeCount = closed ? points.length : points.length - 1;
  for (let i = 0; i < edgeCount; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    out.push(a);
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    if (dist > maxSegment) {
      const steps = Math.ceil(dist / maxSegment);
      for (let s = 1; s < steps; s += 1) {
        const t = s / steps;
        out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    }
  }
  if (!closed) out.push(points[points.length - 1]);
  return out;
}

function mapFlatPaths(
  flat: FlatSubpath[],
  bounds: Bounds,
  map: (u: number, v: number) => Point,
): FlatSubpath[] {
  const width = bounds.maxX - bounds.minX;
  const height = bounds.maxY - bounds.minY;
  const safeW = Math.abs(width) < 1e-9 ? 1 : width;
  const safeH = Math.abs(height) < 1e-9 ? 1 : height;
  const maxSegment = Math.max(1, Math.min(Math.abs(width), Math.abs(height)) / 128);
  return flat.map((poly) => ({
    closed: poly.closed,
    points: densifyPolyline(poly.points, poly.closed, maxSegment).map((p) => {
      const u = (p.x - bounds.minX) / safeW;
      const v = (p.y - bounds.minY) / safeH;
      return map(u, v);
    }),
  }));
}

export function warpFlatPathsWithEnvelope(
  flat: FlatSubpath[],
  bounds: Bounds,
  grid: EnvelopeGrid,
  simplifyTolerance = 0.05,
): FlatSubpath[] {
  const mapper = createEnvelopeMapper(grid);
  const mapped = mapFlatPaths(flat, bounds, mapper);
  return simplifyTolerance > 0 ? simplifyFlatPath(mapped, simplifyTolerance) : mapped;
}

export function warpFlatPathsWithEnvelopeSides(
  flat: FlatSubpath[],
  bounds: Bounds,
  sides: EnvelopeSides,
  simplifyTolerance = 0.05,
): FlatSubpath[] {
  const mapper = createEnvelopeSideMapper(sides);
  const mapped = mapFlatPaths(flat, bounds, mapper);
  return simplifyTolerance > 0 ? simplifyFlatPath(mapped, simplifyTolerance) : mapped;
}

export function warpFlatPathsWithPerspective(
  flat: FlatSubpath[],
  bounds: Bounds,
  quad: Point[],
  simplifyTolerance = 0.05,
): FlatSubpath[] {
  const mapper = createQuadMapper(quad);
  const mapped = mapFlatPaths(flat, bounds, mapper);
  return simplifyTolerance > 0 ? simplifyFlatPath(mapped, simplifyTolerance) : mapped;
}

export function warpPathDataWithEnvelope(
  path: PathData,
  bounds: Bounds,
  grid: EnvelopeGrid,
  flattenTolerance = 0.2,
  simplifyTolerance = 0.05,
): PathData {
  const flat = flattenPathData(path, flattenTolerance);
  const warped = warpFlatPathsWithEnvelope(flat, bounds, grid, simplifyTolerance);
  return polylinesToPathData(warped);
}

export function warpPathDataWithEnvelopeSides(
  path: PathData,
  bounds: Bounds,
  sides: EnvelopeSides,
  flattenTolerance = 0.2,
  simplifyTolerance = 0.05,
): PathData {
  const flat = flattenPathData(path, flattenTolerance);
  const warped = warpFlatPathsWithEnvelopeSides(flat, bounds, sides, simplifyTolerance);
  return polylinesToPathData(warped);
}

export function warpPathDataWithPerspective(
  path: PathData,
  bounds: Bounds,
  quad: Point[],
  flattenTolerance = 0.2,
  simplifyTolerance = 0.05,
): PathData {
  const flat = flattenPathData(path, flattenTolerance);
  const warped = warpFlatPathsWithPerspective(flat, bounds, quad, simplifyTolerance);
  return polylinesToPathData(warped);
}

export function createPerspectiveQuad(bounds: Bounds): Point[] {
  return [
    { x: bounds.minX, y: bounds.minY },
    { x: bounds.maxX, y: bounds.minY },
    { x: bounds.maxX, y: bounds.maxY },
    { x: bounds.minX, y: bounds.maxY },
  ];
}
