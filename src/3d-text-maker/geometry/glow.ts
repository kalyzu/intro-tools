import type { PathData, PathPoint } from '../model';
import { getPathBounds, pathToD, transformPathData } from './path';

const INF = 1e12;

function edt1d(
  f: Float64Array,
  n: number,
  d: Float64Array,
  v: Int32Array,
  z: Float64Array,
): void {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q += 1) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k -= 1;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k += 1;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q += 1) {
    while (z[k + 1] < q) k += 1;
    const dq = q - v[k];
    d[q] = dq * dq + f[v[k]];
  }
}

/**
 * Exact Euclidean distance transform. `feature[i] !== 0` marks zero-distance
 * source pixels; all other pixels receive the distance to the nearest source.
 */
export function euclideanDistanceField(
  feature: Uint8Array,
  width: number,
  height: number,
): Float32Array {
  const size = width * height;
  const grid = new Float64Array(size);
  for (let i = 0; i < size; i += 1) {
    grid[i] = feature[i] ? 0 : INF;
  }
  const maxDim = Math.max(width, height);
  const f = new Float64Array(maxDim);
  const d = new Float64Array(maxDim);
  const v = new Int32Array(maxDim);
  const z = new Float64Array(maxDim + 1);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      f[x] = grid[y * width + x];
    }
    edt1d(f, width, d, v, z);
    for (let x = 0; x < width; x += 1) {
      grid[y * width + x] = d[x];
    }
  }
  const out = new Float32Array(size);
  for (let x = 0; x < width; x += 1) {
    for (let y = 0; y < height; y += 1) {
      f[y] = grid[y * width + x];
    }
    edt1d(f, height, d, v, z);
    for (let y = 0; y < height; y += 1) {
      out[y * width + x] = Math.sqrt(d[y]);
    }
  }
  return out;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpHandle(
  aValue: number | null,
  aAnchor: number,
  bValue: number | null,
  bAnchor: number,
  t: number,
): number | null {
  if (aValue === null && bValue === null) return null;
  return lerp(aValue ?? aAnchor, bValue ?? bAnchor, t);
}

function pathsCompatible(start: PathData, end: PathData): boolean {
  if (start.length !== end.length || start.length === 0) return false;
  for (let i = 0; i < start.length; i += 1) {
    if (start[i].closed !== end[i].closed) return false;
    if (start[i].points.length !== end[i].points.length) return false;
  }
  return true;
}

function interpolatePoint(a: PathPoint, b: PathPoint, t: number): PathPoint {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    inX: lerpHandle(a.inX, a.x, b.inX, b.x, t),
    inY: lerpHandle(a.inY, a.y, b.inY, b.y, t),
    outX: lerpHandle(a.outX, a.x, b.outX, b.x, t),
    outY: lerpHandle(a.outY, a.y, b.outY, b.y, t),
  };
}

function interpolateByBounds(start: PathData, end: PathData, t: number): PathData {
  const sb = getPathBounds(start);
  const eb = getPathBounds(end);
  if (!sb || !eb) return start;
  const sw = sb.maxX - sb.minX;
  const sh = sb.maxY - sb.minY;
  const tw = lerp(sw, eb.maxX - eb.minX, t);
  const th = lerp(sh, eb.maxY - eb.minY, t);
  const sx = sw > 1e-12 ? tw / sw : 1;
  const sy = sh > 1e-12 ? th / sh : 1;
  const targetMinX = lerp(sb.minX, eb.minX, t);
  const targetMinY = lerp(sb.minY, eb.minY, t);
  return transformPathData(start, {
    a: sx,
    b: 0,
    c: 0,
    d: sy,
    e: targetMinX - sb.minX * sx,
    f: targetMinY - sb.minY * sy,
  });
}

/**
 * Interpolates between an inner shape and an outer boundary copy. Matching
 * path structures interpolate node-for-node (which makes a scaled/translated
 * copy an exact zoom); mismatched structures fall back to a bounds zoom.
 */
export function interpolatePathData(start: PathData, end: PathData, t: number): PathData {
  const clamped = Math.max(0, Math.min(1, t));
  if (!pathsCompatible(start, end)) {
    return interpolateByBounds(start, end, clamped);
  }
  return start.map((aSub, si) => {
    const bSub = end[si];
    return {
      closed: aSub.closed,
      points: aSub.points.map((aPoint, pi) => interpolatePoint(aPoint, bSub.points[pi], clamped)),
    };
  });
}

/**
 * Number of interpolated copies needed to represent `startAlpha` to full
 * 8-bit precision without visible stepping.
 */
export function glowCopyCount(startAlpha: number): number {
  const sa = Math.max(0, Math.min(1, startAlpha));
  if (sa <= 0) return 0;
  return Math.max(2, Math.ceil(sa * 255));
}

/**
 * Composites one anti-aliased copy into the maximum-alpha buffer. Overlapping
 * copies do not stack opacity; each pixel keeps the strongest contribution.
 */
export function accumulateMaxCopy(
  target: Float32Array,
  targetWidth: number,
  targetHeight: number,
  coverageData: Uint8ClampedArray,
  copyWidth: number,
  copyHeight: number,
  offsetX: number,
  offsetY: number,
  opacity: number,
): void {
  if (opacity <= 0 || copyWidth <= 0 || copyHeight <= 0) return;
  const startX = Math.max(0, -offsetX);
  const startY = Math.max(0, -offsetY);
  const endX = Math.min(copyWidth, targetWidth - offsetX);
  const endY = Math.min(copyHeight, targetHeight - offsetY);
  for (let y = startY; y < endY; y += 1) {
    const targetRow = (offsetY + y) * targetWidth + offsetX;
    const copyRow = y * copyWidth;
    for (let x = startX; x < endX; x += 1) {
      const alpha = coverageData[(copyRow + x) * 4 + 3];
      if (alpha === 0) continue;
      const value = opacity * (alpha / 255);
      const index = targetRow + x;
      if (value > target[index]) target[index] = value;
    }
  }
}

export interface GlowBitmap {
  dataUrl: string;
  x: number;
  y: number;
  width: number;
  height: number;
  mime: string;
}

export interface GlowBitmapOptions {
  /** Override the number of interpolated copies. */
  copies?: number;
}

/**
 * Rasterizes the interpolated glow copies directly into one grayscale max
 * buffer. Drawing from the outer, lowest-opacity copy towards the inner,
 * highest-opacity copy with the `lighten` blend mode keeps the per-pixel
 * maximum without any intermediate `getImageData` readbacks or JS pixel loops.
 * The canvas starts opaque black, so the red channel becomes the final alpha.
 */
function renderGlowMax(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  scale: number,
  x0: number,
  y0: number,
  startPath: PathData,
  startFillRule: 'nonzero' | 'evenodd',
  endPath: PathData,
  startAlpha: number,
  copyCount: number,
): ImageData {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, width, height);
  ctx.globalCompositeOperation = 'lighten';
  ctx.setTransform(scale, 0, 0, scale, -x0 * scale, -y0 * scale);

  for (let i = copyCount - 1; i >= 0; i -= 1) {
    const t = i / copyCount;
    const opacity = startAlpha * (1 - t);
    const gray = Math.round(Math.max(0, Math.min(1, opacity)) * 255);
    if (gray <= 0) continue;
    const copyPath = interpolatePathData(startPath, endPath, t);
    ctx.fillStyle = `rgb(${gray},${gray},${gray})`;
    ctx.fill(new Path2D(pathToD(copyPath)), startFillRule);
  }

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  return ctx.getImageData(0, 0, width, height);
}

export function createGlowBitmap(
  startPath: PathData,
  startFillRule: 'nonzero' | 'evenodd',
  endPath: PathData,
  _endFillRule: 'nonzero' | 'evenodd',
  color: [number, number, number],
  startAlpha: number,
  maxDimension = 2048,
  options: GlowBitmapOptions = {},
): GlowBitmap | null {
  const startBounds = getPathBounds(startPath);
  const endBounds = getPathBounds(endPath);
  const bounds = endBounds && startBounds
    ? {
        minX: Math.min(startBounds.minX, endBounds.minX),
        minY: Math.min(startBounds.minY, endBounds.minY),
        maxX: Math.max(startBounds.maxX, endBounds.maxX),
        maxY: Math.max(startBounds.maxY, endBounds.maxY),
      }
    : startBounds ?? endBounds;
  if (!bounds) return null;

  const baseMax = Math.max(
    1e-6,
    bounds.maxX - bounds.minX,
    bounds.maxY - bounds.minY,
  );
  const marginPx = 2;
  const budget = Math.max(1, maxDimension - marginPx * 2 - 2);
  let scale = Math.min(4, budget / baseMax);
  if (!Number.isFinite(scale) || scale <= 0) scale = 1;

  const computeBounds = (s: number) => {
    const pad = marginPx / s;
    const x0 = Math.floor(bounds.minX - pad);
    const y0 = Math.floor(bounds.minY - pad);
    const x1 = Math.ceil(bounds.maxX + pad);
    const y1 = Math.ceil(bounds.maxY + pad);
    return {
      x0,
      y0,
      x1,
      y1,
      width: Math.max(1, Math.ceil((x1 - x0) * s)),
      height: Math.max(1, Math.ceil((y1 - y0) * s)),
    };
  };
  let box = computeBounds(scale);
  for (let i = 0; i < 4 && Math.max(box.width, box.height) > maxDimension; i += 1) {
    scale *= Math.max(0.01, (maxDimension - 0.5) / Math.max(box.width, box.height));
    box = computeBounds(scale);
  }
  const { x0, y0, width, height } = box;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  const sa = Math.max(0, Math.min(1, startAlpha));
  const copyCount = Number.isFinite(options.copies) && (options.copies as number) > 0
    ? Math.floor(options.copies as number)
    : glowCopyCount(sa);
  const image = renderGlowMax(
    ctx,
    width,
    height,
    scale,
    x0,
    y0,
    startPath,
    startFillRule,
    endPath,
    sa,
    copyCount,
  );
  const data = image.data;
  const [r, g, b] = color;
  for (let o = 0; o < data.length; o += 4) {
    const a = data[o];
    if (a === 0) {
      data[o + 1] = 0;
      data[o + 2] = 0;
      data[o + 3] = 0;
      continue;
    }
    data[o] = r;
    data[o + 1] = g;
    data[o + 2] = b;
    data[o + 3] = a;
  }
  ctx.putImageData(image, 0, 0);
  const dataUrl = canvas.toDataURL('image/png');
  return {
    dataUrl,
    x: x0,
    y: y0,
    width: width / scale,
    height: height / scale,
    mime: 'image/png',
  };
}
