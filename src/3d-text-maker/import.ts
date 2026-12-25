import type {
  ImageObject,
  Paint,
  PathData,
  SceneObject,
  StrokeCap,
  StrokeJoin,
} from './model';
import {
  createImageObject,
  createPathObject,
  createTextObject,
  parseCssColor,
} from './model';
import {
  identity,
  multiply,
  scale,
  translate,
  rotateAround,
  type Matrix,
} from './geometry/matrix';
import {
  createEllipsePath,
  createRoundedRectPath,
  parsePathD,
  transformPathData,
  makePoint,
} from './geometry/path';
import { measureTextLocalBounds } from './geometry/text';

export interface SvgImportResult {
  width: number;
  height: number;
  objects: SceneObject[];
  warnings: string[];
}

const SHAPE_TAGS = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);

export function parseSvgTransform(transform: string | null): Matrix {
  if (!transform) return identity();
  let result = identity();
  const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(transform)) !== null) {
    const name = match[1].toLowerCase();
    const args = match[2]
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number);
    if (args.some((n) => !Number.isFinite(n))) continue;
    let m = identity();
    if (name === 'matrix' && args.length >= 6) {
      m = { a: args[0], b: args[1], c: args[2], d: args[3], e: args[4], f: args[5] };
    } else if (name === 'translate' && args.length >= 1) {
      m = translate(args[0], args[1] ?? 0);
    } else if (name === 'scale' && args.length >= 1) {
      m = scale(args[0], args[1] ?? args[0]);
    } else if (name === 'rotate' && args.length >= 1) {
      const rad = (args[0] * Math.PI) / 180;
      if (args.length >= 3) m = rotateAround(rad, args[1], args[2]);
      else m = { a: Math.cos(rad), b: Math.sin(rad), c: -Math.sin(rad), d: Math.cos(rad), e: 0, f: 0 };
    } else if (name === 'skewx' && args.length >= 1) {
      m = { a: 1, b: 0, c: Math.tan((args[0] * Math.PI) / 180), d: 1, e: 0, f: 0 };
    } else if (name === 'skewy' && args.length >= 1) {
      m = { a: 1, b: Math.tan((args[0] * Math.PI) / 180), c: 0, d: 1, e: 0, f: 0 };
    }
    result = multiply(result, m);
  }
  return result;
}

interface StyleState {
  fill: string;
  stroke: string;
  strokeWidth: number;
  strokeJoin: StrokeJoin;
  strokeCap: StrokeCap;
  fillRule: 'nonzero' | 'evenodd';
  fillOpacity: number;
  strokeOpacity: number;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  fontStyle: 'normal' | 'italic';
  letterSpacing: number;
  textAnchor: string;
}

function defaultStyleState(): StyleState {
  return {
    fill: 'black',
    stroke: 'none',
    strokeWidth: 1,
    strokeJoin: 'miter',
    strokeCap: 'butt',
    fillRule: 'nonzero',
    fillOpacity: 1,
    strokeOpacity: 1,
    fontFamily: 'sans-serif',
    fontSize: 16,
    fontWeight: 400,
    fontStyle: 'normal',
    letterSpacing: 0,
    textAnchor: 'start',
  };
}

function parseInlineStyle(style: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!style) return map;
  for (const part of style.split(';')) {
    const idx = part.indexOf(':');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim().toLowerCase();
    const value = part.slice(idx + 1).trim();
    if (key) map.set(key, value);
  }
  return map;
}

function readStyle(el: Element, inline: Map<string, string>, name: string): string | null {
  const inlineValue = inline.get(name);
  if (inlineValue !== undefined) return inlineValue;
  return el.getAttribute(name);
}

function parseNum(value: string | null, fallback = 0): number {
  if (value === null) return fallback;
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : fallback;
}

function applyStyleElement(
  parent: StyleState,
  el: Element,
  inline: Map<string, string>,
): StyleState {
  const next: StyleState = { ...parent };
  const fill = readStyle(el, inline, 'fill');
  if (fill !== null && fill.trim() !== '') next.fill = fill.trim();
  const stroke = readStyle(el, inline, 'stroke');
  if (stroke !== null && stroke.trim() !== '') next.stroke = stroke.trim();
  const sw = readStyle(el, inline, 'stroke-width');
  if (sw !== null) next.strokeWidth = parseNum(sw, next.strokeWidth);
  const join = readStyle(el, inline, 'stroke-linejoin');
  if (join === 'round' || join === 'bevel' || join === 'miter') next.strokeJoin = join;
  const cap = readStyle(el, inline, 'stroke-linecap');
  if (cap === 'round' || cap === 'square' || cap === 'butt') next.strokeCap = cap;
  const fr = readStyle(el, inline, 'fill-rule');
  if (fr === 'evenodd' || fr === 'nonzero') next.fillRule = fr;
  const fo = readStyle(el, inline, 'fill-opacity');
  if (fo !== null) next.fillOpacity = Math.max(0, Math.min(1, parseNum(fo, next.fillOpacity)));
  const so = readStyle(el, inline, 'stroke-opacity');
  if (so !== null) next.strokeOpacity = Math.max(0, Math.min(1, parseNum(so, next.strokeOpacity)));
  const ff = readStyle(el, inline, 'font-family');
  if (ff !== null && ff.trim() !== '') next.fontFamily = ff.trim();
  const fs = readStyle(el, inline, 'font-size');
  if (fs !== null) next.fontSize = parseNum(fs, next.fontSize);
  const fw = readStyle(el, inline, 'font-weight');
  if (fw !== null) {
    const lower = fw.trim().toLowerCase();
    if (lower === 'bold' || lower === 'bolder') next.fontWeight = 700;
    else if (lower === 'normal' || lower === 'lighter') next.fontWeight = 400;
    else next.fontWeight = Math.max(1, Math.min(1000, parseNum(lower, next.fontWeight)));
  }
  const fst = readStyle(el, inline, 'font-style');
  if (fst !== null) next.fontStyle = /italic|oblique/i.test(fst) ? 'italic' : 'normal';
  const ls = readStyle(el, inline, 'letter-spacing');
  if (ls !== null) next.letterSpacing = ls.trim() === 'normal' ? 0 : parseNum(ls, next.letterSpacing);
  const ta = readStyle(el, inline, 'text-anchor');
  if (ta !== null) next.textAnchor = ta.trim();
  return next;
}

function parseOffset(value: string | null): number {
  if (!value) return 0;
  const trimmed = value.trim();
  if (trimmed.endsWith('%')) return Math.max(0, Math.min(1, parseFloat(trimmed) / 100));
  return Math.max(0, Math.min(1, parseFloat(trimmed)));
}

interface GradientDefs {
  paints: Map<string, Paint>;
  clipPaths: Map<string, PathData>;
}

function parseGradientsAndClips(root: Element): GradientDefs {
  const paints = new Map<string, Paint>();
  const clipPaths = new Map<string, PathData>();
  const all = Array.from(root.querySelectorAll('*'));
  for (const el of all) {
    const tag = el.localName.toLowerCase();
    const id = el.getAttribute('id');
    if (!id) continue;
    if (tag === 'lineargradient' || tag === 'radialgradient') {
      const stopEls = Array.from(el.querySelectorAll('*')).filter(
        (s) => s.localName.toLowerCase() === 'stop',
      );
      const stops: Array<{ offset: number; color: { h: number; s: number; v: number; a: number } }> = [];
      for (const stopEl of stopEls) {
        const inline = parseInlineStyle(stopEl.getAttribute('style'));
        const rawColor =
          readStyle(stopEl, inline, 'stop-color') ??
          stopEl.getAttribute('stop-color') ??
          'black';
        const color = parseCssColor(rawColor) ?? { h: 0, s: 0, v: 0, a: 1 };
        const stopOpacity = parseNum(
          readStyle(stopEl, inline, 'stop-opacity') ?? stopEl.getAttribute('stop-opacity'),
          1,
        );
        color.a *= Math.max(0, Math.min(1, stopOpacity));
        stops.push({ offset: parseOffset(readStyle(stopEl, inline, 'offset') ?? stopEl.getAttribute('offset')), color });
      }
      if (stops.length === 0) continue;
      stops.sort((a, b) => a.offset - b.offset);
      if (tag === 'radialgradient') {
        paints.set(id, {
          type: 'radial',
          stops: [
            { color: stops[0].color, offset: stops[0].offset },
            { color: stops[stops.length - 1].color, offset: stops[stops.length - 1].offset },
          ],
          angle: 0,
        });
      } else {
        const parseCoord = (attr: string, fallback: number): number => {
          const raw = el.getAttribute(attr);
          if (raw === null) return fallback;
          const trimmed = raw.trim();
          if (trimmed.endsWith('%')) return parseFloat(trimmed) / 100;
          return parseFloat(trimmed);
        };
        const x1 = parseCoord('x1', 0);
        const y1 = parseCoord('y1', 0);
        const x2 = parseCoord('x2', 1);
        const y2 = parseCoord('y2', 0);
        const angle = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
        paints.set(id, {
          type: 'linear',
          stops: [
            { color: stops[0].color, offset: stops[0].offset },
            { color: stops[stops.length - 1].color, offset: stops[stops.length - 1].offset },
          ],
          angle,
        });
      }
    } else if (tag === 'clippath') {
      const paths: PathData = [];
      for (const child of Array.from(el.children)) {
        const childTag = child.localName.toLowerCase();
        if (!SHAPE_TAGS.has(childTag)) continue;
        const geometry = shapeToPath(child);
        if (!geometry) continue;
        paths.push(...transformPathData(geometry, parseSvgTransform(child.getAttribute('transform'))));
      }
      if (paths.length > 0) clipPaths.set(id, paths);
    }
  }
  return { paints, clipPaths };
}

function parsePaintValue(
  raw: string,
  opacity: number,
  gradientDefs: Map<string, Paint>,
): Paint | null {
  const value = raw.trim();
  if (!value || value === 'none' || value === 'transparent') return null;
  const urlMatch = /^url\(\s*['"]?#([^)'"]+)['"]?\s*\)/.exec(value);
  if (urlMatch) {
    const paint = gradientDefs.get(urlMatch[1]);
    if (!paint) return null;
    if (paint.type === 'solid') {
      const cloned = structuredClone(paint);
      cloned.color.a *= opacity;
      return cloned;
    }
    const cloned = structuredClone(paint);
    cloned.stops[0].color.a *= opacity;
    cloned.stops[1].color.a *= opacity;
    return cloned;
  }
  const color = parseCssColor(value);
  if (!color) return null;
  color.a *= opacity;
  return { type: 'solid', color };
}

function shapeToPath(el: Element): PathData | null {
  const tag = el.localName.toLowerCase();
  if (tag === 'path') {
    const d = el.getAttribute('d');
    if (!d) return null;
    try {
      return parsePathD(d);
    } catch {
      return null;
    }
  }
  if (tag === 'rect') {
    const x = parseNum(el.getAttribute('x'));
    const y = parseNum(el.getAttribute('y'));
    const w = parseNum(el.getAttribute('width'));
    const h = parseNum(el.getAttribute('height'));
    if (w <= 0 || h <= 0) return null;
    const rx = parseNum(el.getAttribute('rx'), parseNum(el.getAttribute('ry')));
    const ry = parseNum(el.getAttribute('ry'), rx);
    return createRoundedRectPath(x, y, w, h, rx, ry);
  }
  if (tag === 'circle') {
    const cx = parseNum(el.getAttribute('cx'));
    const cy = parseNum(el.getAttribute('cy'));
    const r = parseNum(el.getAttribute('r'));
    if (r <= 0) return null;
    return createEllipsePath(cx, cy, r, r);
  }
  if (tag === 'ellipse') {
    const cx = parseNum(el.getAttribute('cx'));
    const cy = parseNum(el.getAttribute('cy'));
    const rx = parseNum(el.getAttribute('rx'));
    const ry = parseNum(el.getAttribute('ry'));
    if (rx <= 0 || ry <= 0) return null;
    return createEllipsePath(cx, cy, rx, ry);
  }
  if (tag === 'line') {
    const x1 = parseNum(el.getAttribute('x1'));
    const y1 = parseNum(el.getAttribute('y1'));
    const x2 = parseNum(el.getAttribute('x2'));
    const y2 = parseNum(el.getAttribute('y2'));
    return [{ closed: false, points: [makePoint(x1, y1), makePoint(x2, y2)] }];
  }
  if (tag === 'polyline' || tag === 'polygon') {
    const raw = el.getAttribute('points') ?? '';
    const nums = raw
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter((n) => Number.isFinite(n));
    if (nums.length < 4) return null;
    const points = [];
    for (let i = 0; i + 1 < nums.length; i += 2) {
      points.push(makePoint(nums[i], nums[i + 1]));
    }
    return [{ closed: tag === 'polygon', points }];
  }
  return null;
}

function extractSimpleText(
  el: Element,
  fontSize: number,
): { text: string; lineHeight: number; firstY: number } {
  const tspans = Array.from(el.children).filter(
    (c) => c.localName.toLowerCase() === 'tspan',
  );
  if (tspans.length === 0) {
    return {
      text: (el.textContent ?? '').replace(/^\s+|\s+$/g, ''),
      lineHeight: 1.15,
      firstY: parseNum(el.getAttribute('y')),
    };
  }
  const lines: string[] = [];
  const ys: number[] = [];
  for (const ts of tspans) {
    lines.push(ts.textContent ?? '');
    ys.push(parseNum(ts.getAttribute('y'), parseNum(el.getAttribute('y'))));
  }
  const firstY = ys[0] ?? parseNum(el.getAttribute('y'));
  let lineHeight = 1.15;
  if (ys.length > 1) {
    let deltaSum = 0;
    for (let i = 1; i < ys.length; i += 1) deltaSum += ys[i] - ys[i - 1];
    const avg = deltaSum / (ys.length - 1);
    if (Number.isFinite(avg) && avg > 0 && fontSize > 0) {
      lineHeight = avg / fontSize;
    }
  }
  return { text: lines.join('\n'), lineHeight, firstY };
}

function parseCssFontFamilyForImport(family: string): string {
  const first = family.split(',')[0]?.trim() ?? '';
  return first.replace(/^["']|["']$/g, '') || 'sans-serif';
}

export function parseSvgToObjects(svgText: string): SvgImportResult {
  const parser = new DOMParser();
  const xml = parser.parseFromString(svgText, 'image/svg+xml');
  const parseError = xml.querySelector('parsererror');
  if (parseError) {
    throw new Error('Invalid SVG file');
  }
  const root = xml.documentElement;
  if (!root || root.localName.toLowerCase() !== 'svg') {
    throw new Error('Not an SVG document');
  }
  const warnings: string[] = [];
  const viewBoxRaw = root.getAttribute('viewBox');
  let viewBox: [number, number, number, number] | null = null;
  if (viewBoxRaw) {
    const nums = viewBoxRaw.trim().split(/[\s,]+/).map(Number);
    if (nums.length === 4 && nums.every(Number.isFinite)) {
      viewBox = [nums[0], nums[1], nums[2], nums[3]];
    }
  }
  const widthAttr = parseFloat(root.getAttribute('width') ?? '');
  const heightAttr = parseFloat(root.getAttribute('height') ?? '');
  let width: number;
  let height: number;
  let rootMatrix: Matrix = identity();
  if (viewBox) {
    const [, , vbW, vbH] = viewBox;
    width = Number.isFinite(widthAttr) && widthAttr > 0 ? widthAttr : vbW;
    height = Number.isFinite(heightAttr) && heightAttr > 0 ? heightAttr : vbH;
    const sx = vbW !== 0 ? width / vbW : 1;
    const sy = vbH !== 0 ? height / vbH : 1;
    rootMatrix = multiply(scale(sx, sy), translate(-viewBox[0], -viewBox[1]));
  } else {
    width = Number.isFinite(widthAttr) && widthAttr > 0 ? widthAttr : 800;
    height = Number.isFinite(heightAttr) && heightAttr > 0 ? heightAttr : 600;
  }

  const { paints, clipPaths } = parseGradientsAndClips(root);
  const objects: SceneObject[] = [];

  const addFromElement = (
    el: Element,
    parentMatrix: Matrix,
    inheritedStyle: StyleState,
    groupOpacity: number,
    activeClip: { path: PathData; rule: 'nonzero' | 'evenodd' } | null,
  ): void => {
    const tag = el.localName.toLowerCase();
    if (
      tag === 'defs' ||
      tag === 'style' ||
      tag === 'title' ||
      tag === 'desc' ||
      tag === 'metadata' ||
      tag === 'lineargradient' ||
      tag === 'radialgradient' ||
      tag === 'clippath' ||
      tag === 'filter' ||
      tag === 'mask' ||
      tag === 'pattern' ||
      tag === 'symbol'
    ) {
      return;
    }
    const inline = parseInlineStyle(el.getAttribute('style'));
    const display = readStyle(el, inline, 'display');
    const visibility = readStyle(el, inline, 'visibility');
    if (display === 'none' || visibility === 'hidden') return;

    const style = applyStyleElement(inheritedStyle, el, inline);
    const localMatrix = parseSvgTransform(el.getAttribute('transform'));
    const worldMatrix = multiply(parentMatrix, localMatrix);
    const elementOpacity = Math.max(0, Math.min(1, parseNum(readStyle(el, inline, 'opacity'), 1)));

    const clipAttr = readStyle(el, inline, 'clip-path');
    let nextClip = activeClip;
    if (clipAttr) {
      const m = /url\(\s*['"]?#([^)'"]+)['"]?\s*\)/.exec(clipAttr);
      if (m) {
        const clip = clipPaths.get(m[1]);
        if (clip) nextClip = { path: clip, rule: 'nonzero' };
      }
    }

    if (tag === 'svg' || tag === 'g' || tag === 'a') {
      for (const child of Array.from(el.children)) {
        addFromElement(child, worldMatrix, style, groupOpacity * elementOpacity, nextClip);
      }
      return;
    }

    if (tag === 'use') {
      warnings.push('Skipped <use> element (not supported)');
      return;
    }

    if (SHAPE_TAGS.has(tag)) {
      const geometry = shapeToPath(el);
      if (!geometry) return;
      const fill = parsePaintValue(style.fill, style.fillOpacity, paints);
      const strokePaint = parsePaintValue(style.stroke, style.strokeOpacity, paints);
      const obj = createPathObject(geometry, {
        transform: worldMatrix,
        fill,
        stroke:
          strokePaint && style.strokeWidth > 0
            ? {
                paint: strokePaint,
                width: style.strokeWidth,
                join: style.strokeJoin,
                cap: style.strokeCap,
              }
            : null,
        opacity: groupOpacity * elementOpacity,
        fillRule: style.fillRule,
      });
      objects.push(obj);
      return;
    }

    if (tag === 'text') {
      const rawText = (el.textContent ?? '').replace(/^\s+|\s+$/g, '');
      if (!rawText) return;
      const fontSize = style.fontSize;
      const { text, lineHeight: lineHeightMultiplier, firstY } = extractSimpleText(el, fontSize);
      const x = parseNum(el.getAttribute('x'));
      const y = Number.isFinite(firstY) ? firstY : parseNum(el.getAttribute('y'));
      const fill = parsePaintValue(style.fill, style.fillOpacity, paints);
      const strokePaint = parsePaintValue(style.stroke, style.strokeOpacity, paints);
      const obj = createTextObject(text, {
        transform: multiply(worldMatrix, translate(x, y)),
        fontFamily: parseCssFontFamilyForImport(style.fontFamily),
        fontWeight: style.fontWeight,
        fontStyle: style.fontStyle,
        fontSize,
        lineHeight: lineHeightMultiplier,
        letterSpacing: style.letterSpacing,
        fill,
        stroke:
          strokePaint && style.strokeWidth > 0
            ? {
                paint: strokePaint,
                width: style.strokeWidth,
                join: style.strokeJoin,
                cap: style.strokeCap,
              }
            : null,
        opacity: groupOpacity * elementOpacity,
      });
      if (style.textAnchor === 'middle' || style.textAnchor === 'end') {
        const bounds = measureTextLocalBounds(obj);
        const shift = style.textAnchor === 'middle' ? -(bounds.maxX + bounds.minX) / 2 : -bounds.maxX;
        obj.transform = multiply(worldMatrix, translate(x + shift, y));
      }
      objects.push(obj);
      return;
    }

    if (tag === 'image') {
      const href =
        el.getAttribute('href') ??
        el.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ??
        el.getAttribute('xlink:href');
      if (!href) return;
      if (!href.startsWith('data:')) {
        warnings.push('Skipped externally linked image');
        return;
      }
      const w = parseNum(el.getAttribute('width'), 100);
      const h = parseNum(el.getAttribute('height'), 100);
      const x = parseNum(el.getAttribute('x'));
      const y = parseNum(el.getAttribute('y'));
      const mimeMatch = /^data:([^;,]+)/.exec(href);
      const img = createImageObject(href, Math.max(1, w), Math.max(1, h), mimeMatch?.[1] ?? 'image/png', {
        transform: multiply(worldMatrix, translate(x, y)),
        opacity: groupOpacity * elementOpacity,
        clipPath: nextClip ? structuredClone(nextClip.path) : null,
        clipRule: nextClip ? nextClip.rule : 'nonzero',
        fill: null,
        stroke: null,
      });
      objects.push(img);
      return;
    }

    if (tag === 'tspan' || tag === 'textpath') {
      warnings.push(`Skipped unsupported <${tag}> element`);
    }
  };

  const rootStyle = applyStyleElement(defaultStyleState(), root, parseInlineStyle(root.getAttribute('style')));
  const rootOpacity = Math.max(0, Math.min(1, parseNum(root.getAttribute('opacity'), 1)));
  for (const child of Array.from(root.children)) {
    addFromElement(child, rootMatrix, rootStyle, rootOpacity, null);
  }
  return { width, height, objects, warnings };
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.readAsDataURL(file);
  });
}

export function getImageDimensions(dataUrl: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth || img.width, height: img.naturalHeight || img.height });
    img.onerror = () => reject(new Error('Could not load image'));
    img.src = dataUrl;
  });
}

export function createImportedImageObject(
  dataUrl: string,
  width: number,
  height: number,
  mime: string,
): ImageObject {
  return createImageObject(dataUrl, width, height, mime);
}
