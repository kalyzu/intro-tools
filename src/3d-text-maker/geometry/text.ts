import type { OpenTypeCommand, OpenTypeFont } from 'opentype.js';
import type { PathData, PathPoint, TextObject } from '../model';
import type { Bounds } from './matrix';
import { makePoint } from './path';

const GENERIC_FAMILIES = new Set([
  'sans-serif',
  'serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
]);

export function cssFontFamily(family: string): string {
  const trimmed = family.trim();
  if (!trimmed) return 'sans-serif';
  if (GENERIC_FAMILIES.has(trimmed.toLowerCase())) return trimmed;
  if (trimmed.includes(',')) return trimmed;
  return `"${trimmed.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function textFontCss(obj: Pick<TextObject, 'fontFamily' | 'fontWeight' | 'fontStyle' | 'fontSize'>): string {
  return `${obj.fontStyle} ${obj.fontWeight} ${obj.fontSize}px ${cssFontFamily(obj.fontFamily)}`;
}

export function opentypeCommandsToPathData(commands: OpenTypeCommand[]): PathData {
  const subpaths: PathData = [];
  let current: { closed: boolean; points: PathPoint[] } | null = null;
  let cx = 0;
  let cy = 0;

  const flush = (): void => {
    if (current && current.points.length > 0) {
      subpaths.push(current);
    }
    current = null;
  };

  const ensure = (x: number, y: number): void => {
    if (!current) {
      current = { closed: false, points: [makePoint(x, y)] };
      cx = x;
      cy = y;
    }
  };

  for (const cmd of commands) {
    const x = cmd.x ?? 0;
    const y = cmd.y ?? 0;
    switch (cmd.type) {
      case 'M':
        flush();
        current = { closed: false, points: [makePoint(x, y)] };
        cx = x;
        cy = y;
        break;
      case 'L':
        ensure(cx, cy);
        (current as { closed: boolean; points: PathPoint[] }).points.push(makePoint(x, y));
        cx = x;
        cy = y;
        break;
      case 'C': {
        ensure(cx, cy);
        const cur = current as { closed: boolean; points: PathPoint[] };
        const prev = cur.points[cur.points.length - 1];
        const x1 = cmd.x1 ?? prev.x;
        const y1 = cmd.y1 ?? prev.y;
        const x2 = cmd.x2 ?? x;
        const y2 = cmd.y2 ?? y;
        prev.outX = x1;
        prev.outY = y1;
        cur.points.push(makePoint(x, y, { inX: x2, inY: y2 }));
        cx = x;
        cy = y;
        break;
      }
      case 'Q': {
        ensure(cx, cy);
        const cur = current as { closed: boolean; points: PathPoint[] };
        const prev = cur.points[cur.points.length - 1];
        const qx = cmd.x1 ?? prev.x;
        const qy = cmd.y1 ?? prev.y;
        const c1x = prev.x + (2 / 3) * (qx - prev.x);
        const c1y = prev.y + (2 / 3) * (qy - prev.y);
        const c2x = x + (2 / 3) * (qx - x);
        const c2y = y + (2 / 3) * (qy - y);
        prev.outX = c1x;
        prev.outY = c1y;
        cur.points.push(makePoint(x, y, { inX: c2x, inY: c2y }));
        cx = x;
        cy = y;
        break;
      }
      case 'Z':
        if (current) {
          current.closed = true;
        }
        break;
      default:
        break;
    }
  }
  flush();
  return subpaths;
}

export function textObjectToPathData(font: OpenTypeFont, obj: TextObject): PathData {
  const lines = obj.text.split('\n');
  const result: PathData = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.length === 0) continue;
    const baselineY = i * obj.fontSize * obj.lineHeight;
    const spacing = obj.letterSpacing !== 0 ? obj.letterSpacing / obj.fontSize : undefined;
    const otPath = font.getPath(line, 0, baselineY, obj.fontSize, {
      kerning: true,
      letterSpacing: spacing,
    });
    result.push(...opentypeCommandsToPathData(otPath.commands));
  }
  return result;
}

let measureContext: CanvasRenderingContext2D | null | undefined;

function getMeasureContext(): CanvasRenderingContext2D | null {
  if (measureContext !== undefined) return measureContext;
  if (typeof document === 'undefined') {
    measureContext = null;
    return null;
  }
  const canvas = document.createElement('canvas');
  measureContext = canvas.getContext('2d');
  return measureContext;
}

export function measureTextLocalBounds(obj: TextObject): Bounds {
  const lines = obj.text.split('\n');
  const ctx = getMeasureContext();
  const lineHeightPx = obj.fontSize * obj.lineHeight;
  let minX = 0;
  let maxX = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  if (!ctx) {
    const approxWidth = Math.max(1, ...lines.map((l) => l.length)) * obj.fontSize * 0.55;
    return {
      minX: 0,
      minY: -obj.fontSize * 0.8,
      maxX: approxWidth,
      maxY: (lines.length - 1) * lineHeightPx + obj.fontSize * 0.25,
    };
  }
  ctx.font = textFontCss(obj);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const m = ctx.measureText(line.length > 0 ? line : 'M');
    const ascent = m.actualBoundingBoxAscent || obj.fontSize * 0.8;
    const descent = m.actualBoundingBoxDescent || obj.fontSize * 0.2;
    const width =
      line.length > 0
        ? m.width + Math.max(0, line.length - 1) * obj.letterSpacing
        : 0;
    const left = m.actualBoundingBoxLeft || 0;
    const right = m.actualBoundingBoxRight || width;
    const baselineY = i * lineHeightPx;
    minX = Math.min(minX, -left);
    maxX = Math.max(maxX, line.length > 0 ? Math.max(width, right) : 0);
    minY = Math.min(minY, baselineY - ascent);
    maxY = Math.max(maxY, baselineY + descent);
  }
  if (!Number.isFinite(minY)) minY = -obj.fontSize * 0.8;
  if (!Number.isFinite(maxY)) maxY = obj.fontSize * 0.2;
  return { minX, minY, maxX, maxY };
}
