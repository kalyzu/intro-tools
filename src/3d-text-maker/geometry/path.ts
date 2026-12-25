import type { PathData, PathPoint, SubPath } from '../model';
import {
  applyMatrix,
  boundsFromPoints,
  formatNumber,
  type Bounds,
  type Matrix,
  type Point,
} from './matrix';

export interface FlatSubpath {
  points: Point[];
  closed: boolean;
}

export interface NearestPathLocation {
  subpathIndex: number;
  segmentIndex: number;
  t: number;
  point: Point;
  distance: number;
}

export function makePoint(
  x: number,
  y: number,
  opts: Partial<Pick<PathPoint, 'inX' | 'inY' | 'outX' | 'outY'>> = {},
): PathPoint {
  return {
    x,
    y,
    inX: opts.inX ?? null,
    inY: opts.inY ?? null,
    outX: opts.outX ?? null,
    outY: opts.outY ?? null,
  };
}

export function copyPoint(p: PathPoint): PathPoint {
  return {
    x: p.x,
    y: p.y,
    inX: p.inX,
    inY: p.inY,
    outX: p.outX,
    outY: p.outY,
  };
}

export function clonePathData(path: PathData): PathData {
  return path.map((sp) => ({
    closed: sp.closed,
    points: sp.points.map(copyPoint),
  }));
}

export function createRectPath(x: number, y: number, width: number, height: number): PathData {
  const x2 = x + width;
  const y2 = y + height;
  return [
    {
      closed: true,
      points: [makePoint(x, y), makePoint(x2, y), makePoint(x2, y2), makePoint(x, y2)],
    },
  ];
}

const KAPPA = 0.5522847498307936;

export function createEllipsePath(cx: number, cy: number, rx: number, ry: number): PathData {
  const ax = Math.abs(rx);
  const ay = Math.abs(ry);
  const kx = ax * KAPPA;
  const ky = ay * KAPPA;
  // Order clockwise starting at the right anchor; in/out handles are consistent
  // with the direction of travel.
  return [
    {
      closed: true,
      points: [
        makePoint(cx + ax, cy, { inX: cx + ax, inY: cy + ky, outX: cx + ax, outY: cy - ky }),
        makePoint(cx, cy - ay, { inX: cx + kx, inY: cy - ay, outX: cx - kx, outY: cy - ay }),
        makePoint(cx - ax, cy, { inX: cx - ax, inY: cy - ky, outX: cx - ax, outY: cy + ky }),
        makePoint(cx, cy + ay, { inX: cx - kx, inY: cy + ay, outX: cx + kx, outY: cy + ay }),
      ],
    },
  ];
}

export function createPolygonPath(
  cx: number,
  cy: number,
  radius: number,
  sides: number,
  rotation = -Math.PI / 2,
): PathData {
  const count = Math.max(3, Math.round(sides));
  const points: PathPoint[] = [];
  for (let i = 0; i < count; i += 1) {
    const angle = rotation + (i / count) * Math.PI * 2;
    points.push(makePoint(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius));
  }
  return [{ closed: true, points }];
}

export function createRoundedRectPath(
  x: number,
  y: number,
  width: number,
  height: number,
  rxRaw: number,
  ryRaw: number,
): PathData {
  if (rxRaw <= 0 && ryRaw <= 0) return createRectPath(x, y, width, height);
  const rx = Math.min(Math.abs(rxRaw) || Math.abs(ryRaw), width / 2);
  const ry = Math.min(Math.abs(ryRaw) || Math.abs(rxRaw), height / 2);
  const kx = rx * KAPPA;
  const ky = ry * KAPPA;
  const x2 = x + width;
  const y2 = y + height;
  const points: PathPoint[] = [
    makePoint(x + rx, y, { inX: x + rx - kx, inY: y }),
    makePoint(x2 - rx, y, { outX: x2 - rx + kx, outY: y }),
    makePoint(x2, y + ry, { inX: x2, inY: y + ry - ky }),
    makePoint(x2, y2 - ry, { outX: x2, outY: y2 - ry + ky }),
    makePoint(x2 - rx, y2, { inX: x2 - rx + kx, inY: y2 }),
    makePoint(x + rx, y2, { outX: x + rx - kx, outY: y2 }),
    makePoint(x, y2 - ry, { inX: x, inY: y2 - ry + ky }),
    makePoint(x, y + ry, { outX: x, outY: y + ry - ky }),
  ];
  return [{ closed: true, points }];
}

function hasOut(p: PathPoint): boolean {
  return p.outX !== null && p.outY !== null;
}

function hasIn(p: PathPoint): boolean {
  return p.inX !== null && p.inY !== null;
}

function segmentIsCurve(a: PathPoint, b: PathPoint): boolean {
  return hasOut(a) || hasIn(b);
}

function pushSegment(d: string[], a: PathPoint, b: PathPoint): void {
  if (segmentIsCurve(a, b)) {
    const c1x = hasOut(a) ? (a.outX as number) : a.x;
    const c1y = hasOut(a) ? (a.outY as number) : a.y;
    const c2x = hasIn(b) ? (b.inX as number) : b.x;
    const c2y = hasIn(b) ? (b.inY as number) : b.y;
    d.push(
      `C${formatNumber(c1x)} ${formatNumber(c1y)} ${formatNumber(c2x)} ${formatNumber(c2y)} ${formatNumber(b.x)} ${formatNumber(b.y)}`,
    );
  } else {
    d.push(`L${formatNumber(b.x)} ${formatNumber(b.y)}`);
  }
}

export function pathToD(path: PathData): string {
  const parts: string[] = [];
  for (const sp of path) {
    if (sp.points.length === 0) continue;
    const first = sp.points[0];
    parts.push(`M${formatNumber(first.x)} ${formatNumber(first.y)}`);
    const n = sp.points.length;
    if (sp.closed) {
      if (n === 1) {
        parts.push('Z');
        continue;
      }
      for (let i = 0; i < n - 1; i += 1) {
        pushSegment(parts, sp.points[i], sp.points[i + 1]);
      }
      const last = sp.points[n - 1];
      if (segmentIsCurve(last, first)) {
        pushSegment(parts, last, first);
      }
      parts.push('Z');
    } else {
      for (let i = 0; i < n - 1; i += 1) {
        pushSegment(parts, sp.points[i], sp.points[i + 1]);
      }
    }
  }
  return parts.join(' ');
}

interface ArcSegment {
  c1: Point;
  c2: Point;
  end: Point;
}

export function arcToCubicSegments(
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  rotationDeg: number,
  largeArc: boolean,
  sweep: boolean,
  x2: number,
  y2: number,
): ArcSegment[] {
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-9 || ry < 1e-9 || (Math.abs(x1 - x2) < 1e-12 && Math.abs(y1 - y2) < 1e-12)) {
    return [{ c1: { x: x1, y: y1 }, c2: { x: x2, y: y2 }, end: { x: x2, y: y2 } }];
  }
  const phi = (rotationDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const x1p = cosPhi * dx + sinPhi * dy;
  const y1p = -sinPhi * dx + cosPhi * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const scale = Math.sqrt(lambda);
    rx *= scale;
    ry *= scale;
  }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const factor = den === 0 ? 0 : Math.sqrt(Math.max(0, num / den)) * (largeArc === sweep ? -1 : 1);
  const cxp = (factor * rx * y1p) / ry;
  const cyp = (-factor * ry * x1p) / rx;
  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;

  const angleBetween = (ux: number, uy: number, vx: number, vy: number): number => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    let ang = Math.acos(Math.min(1, Math.max(-1, len === 0 ? 1 : dot / len)));
    if (ux * vy - uy * vx < 0) ang = -ang;
    return ang;
  };
  const vx1 = (x1p - cxp) / rx;
  const vy1 = (y1p - cyp) / ry;
  const vx2 = (-x1p - cxp) / rx;
  const vy2 = (-y1p - cyp) / ry;
  const startAngle = angleBetween(1, 0, vx1, vy1);
  let deltaAngle = angleBetween(vx1, vy1, vx2, vy2);
  if (!sweep && deltaAngle > 0) deltaAngle -= Math.PI * 2;
  if (sweep && deltaAngle < 0) deltaAngle += Math.PI * 2;

  const count = Math.max(1, Math.ceil(Math.abs(deltaAngle) / (Math.PI / 2) - 1e-9));
  const step = deltaAngle / count;
  const alpha = (4 / 3) * Math.tan(step / 4);
  const mapPoint = (ux: number, uy: number): Point => ({
    x: cosPhi * rx * ux - sinPhi * ry * uy + cx,
    y: sinPhi * rx * ux + cosPhi * ry * uy + cy,
  });
  const segments: ArcSegment[] = [];
  for (let i = 0; i < count; i += 1) {
    const a1 = startAngle + step * i;
    const a2 = a1 + step;
    const cos1 = Math.cos(a1);
    const sin1 = Math.sin(a1);
    const cos2 = Math.cos(a2);
    const sin2 = Math.sin(a2);
    const p1 = { x: cos1 - alpha * sin1, y: sin1 + alpha * cos1 };
    const p2 = { x: cos2 + alpha * sin2, y: sin2 - alpha * cos2 };
    const end = { x: cos2, y: sin2 };
    segments.push({
      c1: mapPoint(p1.x, p1.y),
      c2: mapPoint(p2.x, p2.y),
      end: i === count - 1 ? { x: x2, y: y2 } : mapPoint(end.x, end.y),
    });
  }
  return segments;
}

export function parsePathD(d: string): PathData {
  const tokenRe = /[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g;
  const tokens = d.match(tokenRe);
  if (!tokens) return [];
  const subpaths: SubPath[] = [];
  let points: PathPoint[] = [];
  let closed = false;
  let started = false;
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let command = '';
  let index = 0;
  let prevCommand = '';
  let lastCubicControl: Point | null = null;
  let lastQuadControl: Point | null = null;

  const flush = (): void => {
    if (started && points.length > 0) {
      subpaths.push({ closed, points });
    }
    points = [];
    closed = false;
    started = false;
  };

  const peekNumber = (): number | null => {
    if (index >= tokens.length) return null;
    if (/^[a-zA-Z]$/.test(tokens[index])) return null;
    const value = parseFloat(tokens[index]);
    index += 1;
    return value;
  };

  const requireNumber = (): number => {
    const value = peekNumber();
    if (value === null) throw new Error('Invalid SVG path: expected number');
    return value;
  };

  const ensureSubpath = (x: number, y: number): void => {
    if (!started) {
      points = [makePoint(x, y)];
      started = true;
      sx = x;
      sy = y;
      cx = x;
      cy = y;
    }
  };

  const addLineTo = (x: number, y: number): void => {
    ensureSubpath(cx, cy);
    points.push(makePoint(x, y));
    cx = x;
    cy = y;
  };

  const addCubicTo = (x1: number, y1: number, x2: number, y2: number, x: number, y: number): void => {
    ensureSubpath(cx, cy);
    const prev = points[points.length - 1];
    prev.outX = x1;
    prev.outY = y1;
    points.push(makePoint(x, y, { inX: x2, inY: y2 }));
    cx = x;
    cy = y;
    lastCubicControl = { x: x2, y: y2 };
  };

  const addQuadTo = (qx: number, qy: number, x: number, y: number): void => {
    const p0 = { x: cx, y: cy };
    const p3 = { x, y };
    const c1 = {
      x: p0.x + (2 / 3) * (qx - p0.x),
      y: p0.y + (2 / 3) * (qy - p0.y),
    };
    const c2 = {
      x: p3.x + (2 / 3) * (qx - p3.x),
      y: p3.y + (2 / 3) * (qy - p3.y),
    };
    addCubicTo(c1.x, c1.y, c2.x, c2.y, x, y);
  };

  while (index < tokens.length) {
    const token = tokens[index];
    if (/^[a-zA-Z]$/.test(token)) {
      command = token;
      index += 1;
      if (command === 'Z' || command === 'z') {
        if (started) {
          closed = true;
          flush();
        }
        cx = sx;
        cy = sy;
        prevCommand = command;
        lastCubicControl = null;
        lastQuadControl = null;
        command = '';
        continue;
      }
    } else if (!command) {
      throw new Error('Invalid SVG path: missing command');
    }

    const rel = command === command.toLowerCase();
    const upper = command.toUpperCase();
    const ox = rel ? cx : 0;
    const oy = rel ? cy : 0;

    switch (upper) {
      case 'M': {
        const x = requireNumber() + ox;
        const y = requireNumber() + oy;
        flush();
        points = [makePoint(x, y)];
        started = true;
        closed = false;
        cx = x;
        cy = y;
        sx = x;
        sy = y;
        lastCubicControl = null;
        lastQuadControl = null;
        command = rel ? 'l' : 'L';
        prevCommand = rel ? 'm' : 'M';
        break;
      }
      case 'L': {
        const x = requireNumber() + ox;
        const y = requireNumber() + oy;
        addLineTo(x, y);
        lastCubicControl = null;
        lastQuadControl = null;
        prevCommand = command;
        break;
      }
      case 'H': {
        const x = requireNumber() + ox;
        addLineTo(x, cy);
        lastCubicControl = null;
        lastQuadControl = null;
        prevCommand = command;
        break;
      }
      case 'V': {
        const y = requireNumber() + oy;
        addLineTo(cx, y);
        lastCubicControl = null;
        lastQuadControl = null;
        prevCommand = command;
        break;
      }
      case 'C': {
        const x1 = requireNumber() + ox;
        const y1 = requireNumber() + oy;
        const x2 = requireNumber() + ox;
        const y2 = requireNumber() + oy;
        const x = requireNumber() + ox;
        const y = requireNumber() + oy;
        addCubicTo(x1, y1, x2, y2, x, y);
        lastQuadControl = null;
        prevCommand = command;
        break;
      }
      case 'S': {
        const x2 = requireNumber() + ox;
        const y2 = requireNumber() + oy;
        const x = requireNumber() + ox;
        const y = requireNumber() + oy;
        const prevUpper = prevCommand.toUpperCase();
        const lastCtrl = lastCubicControl as Point | null;
        let x1 = cx;
        let y1 = cy;
        if ((prevUpper === 'C' || prevUpper === 'S') && lastCtrl) {
          x1 = 2 * cx - lastCtrl.x;
          y1 = 2 * cy - lastCtrl.y;
        }
        addCubicTo(x1, y1, x2, y2, x, y);
        lastQuadControl = null;
        prevCommand = command;
        break;
      }
      case 'Q': {
        const qx = requireNumber() + ox;
        const qy = requireNumber() + oy;
        const x = requireNumber() + ox;
        const y = requireNumber() + oy;
        addQuadTo(qx, qy, x, y);
        lastQuadControl = { x: qx, y: qy };
        lastCubicControl = null;
        prevCommand = command;
        break;
      }
      case 'T': {
        const x = requireNumber() + ox;
        const y = requireNumber() + oy;
        const prevUpper = prevCommand.toUpperCase();
        const lastCtrl = lastQuadControl as Point | null;
        let qx = cx;
        let qy = cy;
        if ((prevUpper === 'Q' || prevUpper === 'T') && lastCtrl) {
          qx = 2 * cx - lastCtrl.x;
          qy = 2 * cy - lastCtrl.y;
        }
        addQuadTo(qx, qy, x, y);
        lastQuadControl = { x: qx, y: qy };
        lastCubicControl = null;
        prevCommand = command;
        break;
      }
      case 'A': {
        const rx = requireNumber();
        const ry = requireNumber();
        const rotation = requireNumber();
        const largeArc = requireNumber() !== 0;
        const sweep = requireNumber() !== 0;
        const x = requireNumber() + ox;
        const y = requireNumber() + oy;
        ensureSubpath(cx, cy);
        const segments = arcToCubicSegments(cx, cy, rx, ry, rotation, largeArc, sweep, x, y);
        for (const seg of segments) {
          addCubicTo(seg.c1.x, seg.c1.y, seg.c2.x, seg.c2.y, seg.end.x, seg.end.y);
        }
        lastCubicControl = null;
        lastQuadControl = null;
        prevCommand = command;
        break;
      }
      default:
        throw new Error(`Invalid SVG path command: ${command}`);
    }
  }
  flush();

  // Normalize closed subpaths that explicitly ended on their first point.
  for (const sp of subpaths) {
    if (sp.closed && sp.points.length > 2) {
      const first = sp.points[0];
      const last = sp.points[sp.points.length - 1];
      if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-6) {
        first.inX = last.inX;
        first.inY = last.inY;
        sp.points.pop();
      }
    }
  }
  return subpaths;
}

export function transformPathData(path: PathData, m: Matrix): PathData {
  const mapPoint = (x: number | null, y: number | null): Point | null => {
    if (x === null || y === null) return null;
    return applyMatrix(m, { x, y });
  };
  return path.map((sp) => ({
    closed: sp.closed,
    points: sp.points.map((p) => {
      const anchor = applyMatrix(m, p);
      const inner = mapPoint(p.inX, p.inY);
      const outer = mapPoint(p.outX, p.outY);
      return {
        x: anchor.x,
        y: anchor.y,
        inX: inner ? inner.x : null,
        inY: inner ? inner.y : null,
        outX: outer ? outer.x : null,
        outY: outer ? outer.y : null,
      };
    }),
  }));
}

function cubicBounds(
  p0: Point,
  p1: Point,
  p2: Point,
  p3: Point,
  include: (p: Point) => void,
): void {
  include(p0);
  include(p3);
  const roots = (v0: number, v1: number, v2: number, v3: number): number[] => {
    const a = v3 - 3 * v2 + 3 * v1 - v0;
    const b = 2 * (v2 - 2 * v1 + v0);
    const c = v1 - v0;
    const out: number[] = [];
    if (Math.abs(a) < 1e-12) {
      if (Math.abs(b) > 1e-12) out.push(-c / b);
    } else {
      const disc = b * b - 4 * a * c;
      if (disc >= 0) {
        const sq = Math.sqrt(disc);
        out.push((-b + sq) / (2 * a), (-b - sq) / (2 * a));
      }
    }
    return out.filter((t) => t > 0 && t < 1);
  };
  for (const t of roots(p0.x, p1.x, p2.x, p3.x)) {
    const mt = 1 - t;
    include({
      x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
      y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y,
    });
  }
  for (const t of roots(p0.y, p1.y, p2.y, p3.y)) {
    const mt = 1 - t;
    include({
      x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
      y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y,
    });
  }
}

export function getPathBounds(path: PathData): Bounds | null {
  const points: Point[] = [];
  const include = (p: Point): void => {
    points.push(p);
  };
  for (const sp of path) {
    const n = sp.points.length;
    if (n === 0) continue;
    for (const p of sp.points) include({ x: p.x, y: p.y });
    const segCount = sp.closed ? n : n - 1;
    for (let i = 0; i < segCount; i += 1) {
      const a = sp.points[i];
      const b = sp.points[(i + 1) % n];
      if (segmentIsCurve(a, b)) {
        cubicBounds(
          { x: a.x, y: a.y },
          { x: hasOut(a) ? (a.outX as number) : a.x, y: hasOut(a) ? (a.outY as number) : a.y },
          { x: hasIn(b) ? (b.inX as number) : b.x, y: hasIn(b) ? (b.inY as number) : b.y },
          { x: b.x, y: b.y },
          include,
        );
      }
    }
  }
  if (points.length === 0) return null;
  return boundsFromPoints(points);
}

export function cubicAt(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const mt = 1 - t;
  const a = mt * mt * mt;
  const b = 3 * mt * mt * t;
  const c = 3 * mt * t * t;
  const d = t * t * t;
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
  };
}

function flattenCubicRecursive(
  p0: Point,
  p1: Point,
  p2: Point,
  p3: Point,
  tolerance: number,
  depth: number,
  out: Point[],
): void {
  const chordDx = p3.x - p0.x;
  const chordDy = p3.y - p0.y;
  const chordLenSq = chordDx * chordDx + chordDy * chordDy;
  let flat = false;
  if (chordLenSq < 1e-12) {
    flat = Math.hypot(p1.x - p0.x, p1.y - p0.y) <= tolerance && Math.hypot(p2.x - p0.x, p2.y - p0.y) <= tolerance;
  } else {
    const chordLen = Math.sqrt(chordLenSq);
    const d1 = Math.abs((p1.x - p0.x) * chordDy - (p1.y - p0.y) * chordDx) / chordLen;
    const d2 = Math.abs((p2.x - p0.x) * chordDy - (p2.y - p0.y) * chordDx) / chordLen;
    flat = Math.max(d1, d2) <= tolerance;
  }
  if (flat || depth >= 12) {
    out.push(p3);
    return;
  }
  const p01 = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
  const p12 = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
  const p23 = { x: (p2.x + p3.x) / 2, y: (p2.y + p3.y) / 2 };
  const p012 = { x: (p01.x + p12.x) / 2, y: (p01.y + p12.y) / 2 };
  const p123 = { x: (p12.x + p23.x) / 2, y: (p12.y + p23.y) / 2 };
  const mid = { x: (p012.x + p123.x) / 2, y: (p012.y + p123.y) / 2 };
  flattenCubicRecursive(p0, p01, p012, mid, tolerance, depth + 1, out);
  flattenCubicRecursive(mid, p123, p23, p3, tolerance, depth + 1, out);
}

export function flattenPathData(path: PathData, tolerance = 0.25): FlatSubpath[] {
  const result: FlatSubpath[] = [];
  for (const sp of path) {
    const n = sp.points.length;
    if (n === 0) continue;
    if (n === 1) {
      result.push({ points: [{ x: sp.points[0].x, y: sp.points[0].y }], closed: sp.closed });
      continue;
    }
    const pts: Point[] = [{ x: sp.points[0].x, y: sp.points[0].y }];
    const segCount = sp.closed ? n : n - 1;
    for (let i = 0; i < segCount; i += 1) {
      const a = sp.points[i];
      const b = sp.points[(i + 1) % n];
      const p0 = { x: a.x, y: a.y };
      const p3 = { x: b.x, y: b.y };
      if (segmentIsCurve(a, b)) {
        const p1 = {
          x: hasOut(a) ? (a.outX as number) : a.x,
          y: hasOut(a) ? (a.outY as number) : a.y,
        };
        const p2 = {
          x: hasIn(b) ? (b.inX as number) : b.x,
          y: hasIn(b) ? (b.inY as number) : b.y,
        };
        flattenCubicRecursive(p0, p1, p2, p3, tolerance, 0, pts);
      } else {
        pts.push(p3);
      }
    }
    if (sp.closed && pts.length > 1) {
      const first = pts[0];
      const last = pts[pts.length - 1];
      if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-9) {
        pts.pop();
      }
    }
    const deduped: Point[] = [];
    for (const p of pts) {
      const prev = deduped[deduped.length - 1];
      if (!prev || Math.hypot(prev.x - p.x, prev.y - p.y) > 1e-9) {
        deduped.push(p);
      }
    }
    result.push({ points: deduped, closed: sp.closed });
  }
  return result;
}

export function polylineToPathData(points: Point[], closed: boolean): PathData {
  if (points.length === 0) return [];
  return [{ closed, points: points.map((p) => makePoint(p.x, p.y)) }];
}

export function polylinesToPathData(polylines: FlatSubpath[]): PathData {
  const out: PathData = [];
  for (const poly of polylines) {
    if (poly.points.length === 0) continue;
    out.push(...polylineToPathData(poly.points, poly.closed));
  }
  return out;
}

export function simplifyPolyline(points: Point[], tolerance: number): Point[] {
  if (points.length <= 2 || tolerance <= 0) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  const tolSq = tolerance * tolerance;
  while (stack.length > 0) {
    const [start, end] = stack.pop() as [number, number];
    const a = points[start];
    const b = points[end];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    let maxDistSq = -1;
    let maxIndex = -1;
    for (let i = start + 1; i < end; i += 1) {
      const p = points[i];
      let distSq: number;
      if (lenSq < 1e-12) {
        distSq = (p.x - a.x) ** 2 + (p.y - a.y) ** 2;
      } else {
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
        const projX = a.x + t * dx;
        const projY = a.y + t * dy;
        distSq = (p.x - projX) ** 2 + (p.y - projY) ** 2;
      }
      if (distSq > maxDistSq) {
        maxDistSq = distSq;
        maxIndex = i;
      }
    }
    if (maxDistSq > tolSq && maxIndex > 0) {
      keep[maxIndex] = 1;
      stack.push([start, maxIndex], [maxIndex, end]);
    }
  }
  const out: Point[] = [];
  for (let i = 0; i < points.length; i += 1) {
    if (keep[i]) out.push(points[i]);
  }
  return out;
}

export function simplifyFlatPath(polylines: FlatSubpath[], tolerance: number): FlatSubpath[] {
  return polylines.map((poly) => ({
    closed: poly.closed,
    points: simplifyPolyline(poly.points, tolerance),
  }));
}

export function windingNumber(ring: Point[], point: Point): number {
  let wn = 0;
  const n = ring.length;
  if (n < 2) return 0;
  for (let i = 0; i < n; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    if (a.y <= point.y) {
      if (b.y > point.y && (b.x - a.x) * (point.y - a.y) - (point.x - a.x) * (b.y - a.y) > 0) {
        wn += 1;
      }
    } else if (b.y <= point.y && (b.x - a.x) * (point.y - a.y) - (point.x - a.x) * (b.y - a.y) < 0) {
      wn -= 1;
    }
  }
  return wn;
}

export function pointInPolygonEvenOdd(ring: Point[], point: Point): boolean {
  let inside = false;
  const n = ring.length;
  if (n < 3) return false;
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const a = ring[i];
    const b = ring[j];
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

export function pointInPathData(
  path: PathData,
  point: Point,
  fillRule: 'nonzero' | 'evenodd' = 'nonzero',
  tolerance = 0.25,
): boolean {
  const flat = flattenPathData(path, tolerance);
  if (fillRule === 'evenodd') {
    let inside = false;
    for (const poly of flat) {
      if (poly.points.length < 3) continue;
      if (pointInPolygonEvenOdd(poly.points, point)) inside = !inside;
    }
    return inside;
  }
  let winding = 0;
  for (const poly of flat) {
    if (poly.points.length < 3) continue;
    winding += windingNumber(poly.points, point);
  }
  return winding !== 0;
}

export function distancePointToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function distanceToPathStroke(
  path: PathData,
  point: Point,
  tolerance = 0.1,
): number {
  const flat = flattenPathData(path, tolerance);
  let best = Infinity;
  for (const poly of flat) {
    const pts = poly.points;
    if (pts.length === 0) continue;
    if (pts.length === 1) {
      best = Math.min(best, Math.hypot(point.x - pts[0].x, point.y - pts[0].y));
      continue;
    }
    const segCount = poly.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < segCount; i += 1) {
      const d = distancePointToSegment(point, pts[i], pts[(i + 1) % pts.length]);
      if (d < best) best = d;
    }
  }
  return best;
}

export function signedAreaFlat(poly: Point[]): number {
  let area = 0;
  const n = poly.length;
  if (n < 3) return 0;
  for (let i = 0; i < n; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2;
}

export function pathAreaAbs(path: PathData, tolerance = 0.25): number {
  const flat = flattenPathData(path, tolerance);
  let area = 0;
  for (const poly of flat) {
    if (poly.points.length < 3) continue;
    area += signedAreaFlat(poly.points);
  }
  return Math.abs(area);
}

export function segmentData(
  path: PathData,
  subpathIndex: number,
  segmentIndex: number,
): { a: PathPoint; b: PathPoint; count: number; nextIndex: number } | null {
  const sp = path[subpathIndex];
  if (!sp) return null;
  const n = sp.points.length;
  const count = sp.closed ? n : Math.max(0, n - 1);
  if (segmentIndex < 0 || segmentIndex >= count || n === 0) return null;
  const nextIndex = (segmentIndex + 1) % n;
  return { a: sp.points[segmentIndex], b: sp.points[nextIndex], count, nextIndex };
}

export function insertPointOnSegment(
  path: PathData,
  subpathIndex: number,
  segmentIndex: number,
  tIn: number,
): PathData {
  const result = clonePathData(path);
  const info = segmentData(result, subpathIndex, segmentIndex);
  if (!info) return result;
  const t = Math.max(0, Math.min(1, tIn));
  const sp = result[subpathIndex];
  const a = info.a;
  const b = info.b;
  const insertIndex = subpathIndex >= 0 && segmentIndex === sp.points.length - 1 && sp.closed ? sp.points.length : info.nextIndex;

  if (!segmentIsCurve(a, b)) {
    const p = makePoint(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
    sp.points.splice(insertIndex, 0, p);
    return result;
  }

  const p0 = { x: a.x, y: a.y };
  const p1 = {
    x: hasOut(a) ? (a.outX as number) : a.x,
    y: hasOut(a) ? (a.outY as number) : a.y,
  };
  const p2 = {
    x: hasIn(b) ? (b.inX as number) : b.x,
    y: hasIn(b) ? (b.inY as number) : b.y,
  };
  const p3 = { x: b.x, y: b.y };
  const q0 = { x: p0.x + (p1.x - p0.x) * t, y: p0.y + (p1.y - p0.y) * t };
  const q1 = { x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t };
  const q2 = { x: p2.x + (p3.x - p2.x) * t, y: p2.y + (p3.y - p2.y) * t };
  const r0 = { x: q0.x + (q1.x - q0.x) * t, y: q0.y + (q1.y - q0.y) * t };
  const r1 = { x: q1.x + (q2.x - q1.x) * t, y: q1.y + (q2.y - q1.y) * t };
  const s = { x: r0.x + (r1.x - r0.x) * t, y: r0.y + (r1.y - r0.y) * t };
  a.outX = q0.x;
  a.outY = q0.y;
  b.inX = q1.x;
  b.inY = q1.y;
  sp.points.splice(insertIndex, 0, makePoint(s.x, s.y, { inX: r0.x, inY: r0.y, outX: r1.x, outY: r1.y }));
  return result;
}

export function nearestPointOnPath(path: PathData, point: Point): NearestPathLocation | null {
  let best: NearestPathLocation | null = null;
  for (let spIndex = 0; spIndex < path.length; spIndex += 1) {
    const sp = path[spIndex];
    const n = sp.points.length;
    if (n === 0) continue;
    const segCount = sp.closed ? n : n - 1;
    if (segCount === 0) {
      const p = { x: sp.points[0].x, y: sp.points[0].y };
      const d = Math.hypot(point.x - p.x, point.y - p.y);
      if (!best || d < best.distance) {
        best = { subpathIndex: spIndex, segmentIndex: 0, t: 0, point: p, distance: d };
      }
      continue;
    }
    for (let segIndex = 0; segIndex < segCount; segIndex += 1) {
      const a = sp.points[segIndex];
      const b = sp.points[(segIndex + 1) % n];
      const p0 = { x: a.x, y: a.y };
      const p1 = {
        x: hasOut(a) ? (a.outX as number) : a.x,
        y: hasOut(a) ? (a.outY as number) : a.y,
      };
      const p2 = {
        x: hasIn(b) ? (b.inX as number) : b.x,
        y: hasIn(b) ? (b.inY as number) : b.y,
      };
      const p3 = { x: b.x, y: b.y };
      const isCurve = segmentIsCurve(a, b);
      const evalAt = (t: number): Point =>
        isCurve ? cubicAt(p0, p1, p2, p3, t) : { x: p0.x + (p3.x - p0.x) * t, y: p0.y + (p3.y - p0.y) * t };
      let bestT = 0;
      if (!isCurve) {
        const dx = p3.x - p0.x;
        const dy = p3.y - p0.y;
        const lenSq = dx * dx + dy * dy;
        bestT =
          lenSq > 1e-12
            ? Math.max(0, Math.min(1, ((point.x - p0.x) * dx + (point.y - p0.y) * dy) / lenSq))
            : 0;
        const finalPoint = evalAt(bestT);
        const finalDist = Math.hypot(point.x - finalPoint.x, point.y - finalPoint.y);
        if (!best || finalDist < best.distance) {
          best = {
            subpathIndex: spIndex,
            segmentIndex: segIndex,
            t: bestT,
            point: finalPoint,
            distance: finalDist,
          };
        }
        continue;
      }
      let bestDist = Infinity;
      const samples = 16;
      for (let i = 0; i <= samples; i += 1) {
        const t = i / samples;
        const p = evalAt(t);
        const d = Math.hypot(point.x - p.x, point.y - p.y);
        if (d < bestDist) {
          bestDist = d;
          bestT = t;
        }
      }
      let lo = Math.max(0, bestT - 1 / samples);
      let hi = Math.min(1, bestT + 1 / samples);
      for (let iter = 0; iter < 24; iter += 1) {
        const m1 = lo + (hi - lo) / 3;
        const m2 = hi - (hi - lo) / 3;
        const p1m = evalAt(m1);
        const p2m = evalAt(m2);
        const d1 = Math.hypot(point.x - p1m.x, point.y - p1m.y);
        const d2 = Math.hypot(point.x - p2m.x, point.y - p2m.y);
        if (d1 < d2) {
          hi = m2;
          if (d1 < bestDist) {
            bestDist = d1;
            bestT = m1;
          }
        } else {
          lo = m1;
          if (d2 < bestDist) {
            bestDist = d2;
            bestT = m2;
          }
        }
      }
      const finalPoint = evalAt(bestT);
      const finalDist = Math.hypot(point.x - finalPoint.x, point.y - finalPoint.y);
      if (!best || finalDist < best.distance) {
        best = {
          subpathIndex: spIndex,
          segmentIndex: segIndex,
          t: bestT,
          point: finalPoint,
          distance: finalDist,
        };
      }
    }
  }
  return best;
}

export function splitSubpaths(path: PathData): PathData[] {
  return path.map((sp) => [{ closed: sp.closed, points: sp.points.map(copyPoint) }]);
}

function splitOpenSubpath(sp: SubPath, cuts: number[]): SubPath[] {
  const n = sp.points.length;
  if (n < 2) return [{ closed: false, points: sp.points.map(copyPoint) }];
  const boundaries = Array.from(new Set([0, ...cuts, n - 1].filter((i) => i >= 0 && i < n))).sort(
    (a, b) => a - b,
  );
  const pieces: SubPath[] = [];
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const a = boundaries[i];
    const b = boundaries[i + 1];
    if (b === a) continue;
    const points: PathPoint[] = [];
    for (let k = a; k <= b; k += 1) {
      const p = copyPoint(sp.points[k]);
      if (k === a && a !== 0) {
        p.inX = null;
        p.inY = null;
      }
      if (k === b && b !== n - 1) {
        p.outX = null;
        p.outY = null;
      }
      points.push(p);
    }
    pieces.push({ closed: false, points });
  }
  return pieces;
}

function splitClosedSubpath(sp: SubPath, cuts: number[]): SubPath[] {
  const n = sp.points.length;
  const sortedCuts = Array.from(new Set(cuts.filter((i) => i >= 0 && i < n))).sort((a, b) => a - b);
  if (sortedCuts.length === 0) return [{ closed: true, points: sp.points.map(copyPoint) }];
  if (n < 2) return [{ closed: false, points: sp.points.map(copyPoint) }];
  const pieces: SubPath[] = [];
  for (let c = 0; c < sortedCuts.length; c += 1) {
    const start = sortedCuts[c];
    const end = sortedCuts[(c + 1) % sortedCuts.length];
    const indices: number[] = [start];
    let cur = start;
    const limit = sortedCuts.length === 1 ? n : (end - start + n) % n;
    for (let step = 1; step <= limit; step += 1) {
      cur = (cur + 1) % n;
      indices.push(cur);
    }
    const points: PathPoint[] = [];
    for (let k = 0; k < indices.length; k += 1) {
      const p = copyPoint(sp.points[indices[k]]);
      if (k === 0) {
        p.inX = null;
        p.inY = null;
      }
      if (k === indices.length - 1) {
        p.outX = null;
        p.outY = null;
      }
      points.push(p);
    }
    pieces.push({ closed: false, points });
  }
  return pieces;
}

/**
 * Splits path subpaths at the selected anchor nodes (keys are "subpath:point").
 * Uncut subpaths remain together in a leading path; every cut piece becomes its own path.
 */
export function splitPathAtNodes(path: PathData, selectedKeys: Set<string>): PathData[] {
  const cutsBySubpath = new Map<number, number[]>();
  for (const key of selectedKeys) {
    const [spStr, ptStr] = key.split(':');
    const sp = Number(spStr);
    const pt = Number(ptStr);
    if (!Number.isInteger(sp) || !Number.isInteger(pt)) continue;
    const arr = cutsBySubpath.get(sp) ?? [];
    arr.push(pt);
    cutsBySubpath.set(sp, arr);
  }
  let anyCuts = false;
  const uncut: SubPath[] = [];
  const pieces: PathData[] = [];
  for (let spIndex = 0; spIndex < path.length; spIndex += 1) {
    const sp = path[spIndex];
    const cuts = cutsBySubpath.get(spIndex) ?? [];
    if (cuts.length === 0) {
      uncut.push({ closed: sp.closed, points: sp.points.map(copyPoint) });
      continue;
    }
    anyCuts = true;
    const result = sp.closed ? splitClosedSubpath(sp, cuts) : splitOpenSubpath(sp, cuts);
    for (const piece of result) {
      pieces.push([piece]);
    }
  }
  if (!anyCuts) {
    return [clonePathData(path)];
  }
  const out: PathData[] = [];
  if (uncut.length > 0) out.push(uncut);
  out.push(...pieces);
  return out;
}

export function removePathNodes(path: PathData, selectedKeys: Set<string>): PathData {
  const result = clonePathData(path);
  const bySubpath = new Map<number, Set<number>>();
  for (const key of selectedKeys) {
    const [spStr, ptStr] = key.split(':');
    const sp = Number(spStr);
    const pt = Number(ptStr);
    if (!Number.isInteger(sp) || !Number.isInteger(pt)) continue;
    const set = bySubpath.get(sp) ?? new Set<number>();
    set.add(pt);
    bySubpath.set(sp, set);
  }
  const out: PathData = [];
  for (let spIndex = 0; spIndex < result.length; spIndex += 1) {
    const sp = result[spIndex];
    const remove = bySubpath.get(spIndex);
    if (!remove || remove.size === 0) {
      out.push(sp);
      continue;
    }
    // Dropping an anchor automatically joins its neighbours using their existing
    // outgoing/incoming handles, which keeps the remaining curve editable.
    const kept = sp.points.filter((_, i) => !remove.has(i)).map(copyPoint);
    if (kept.length === 0) continue;
    if (kept.length === 1) {
      out.push({ closed: false, points: kept });
    } else {
      out.push({ closed: sp.closed, points: kept });
    }
  }
  return out;
}
