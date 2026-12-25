import type { Matrix } from './geometry/matrix';

export interface HSVColor {
  h: number; // 0..360
  s: number; // 0..1
  v: number; // 0..1
  a: number; // 0..1
}

export interface GradientStop {
  color: HSVColor;
  offset: number; // 0..1
}

export type Paint =
  | { type: 'solid'; color: HSVColor }
  | {
      type: 'linear' | 'radial';
      stops: [GradientStop, GradientStop];
      angle: number; // degrees, linear only (0 = left to right, 90 = top to bottom)
    };

export type StrokeJoin = 'miter' | 'round' | 'bevel';
export type StrokeCap = 'butt' | 'round' | 'square';

export interface StrokeStyle {
  paint: Paint;
  width: number;
  join: StrokeJoin;
  cap: StrokeCap;
}

export interface PathPoint {
  x: number;
  y: number;
  inX: number | null;
  inY: number | null;
  outX: number | null;
  outY: number | null;
}

export interface SubPath {
  closed: boolean;
  points: PathPoint[];
}

export type PathData = SubPath[];

export interface BaseObject {
  id: string;
  name?: string;
  transform: Matrix;
  fill: Paint | null;
  stroke: StrokeStyle | null;
  opacity: number;
  blur: number; // Gaussian blur radius in local px
}

export interface PathObject extends BaseObject {
  kind: 'path';
  path: PathData;
  fillRule: 'nonzero' | 'evenodd';
}

export interface TextObject extends BaseObject {
  kind: 'text';
  text: string;
  fontFamily: string;
  fontWeight: number;
  fontStyle: 'normal' | 'italic';
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  fontId: string | null;
}

export interface ImageObject extends BaseObject {
  kind: 'image';
  dataUrl: string;
  width: number;
  height: number;
  mime: string;
  clipPath: PathData | null;
  clipRule: 'nonzero' | 'evenodd';
}

export type SceneObject = PathObject | TextObject | ImageObject;

export interface Layer {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  objects: SceneObject[];
}

export interface DocumentModel {
  width: number;
  height: number;
  layers: Layer[];
  activeLayerId: string;
}

export interface ObjectLocation {
  layer: Layer;
  layerIndex: number;
  object: SceneObject;
  objectIndex: number;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function hsvToRgb(color: Pick<HSVColor, 'h' | 's' | 'v'>): [number, number, number] {
  const h = ((color.h % 360) + 360) % 360;
  const s = clamp(color.s, 0, 1);
  const v = clamp(color.v, 0, 1);
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) {
    r = c;
    g = x;
  } else if (h < 120) {
    r = x;
    g = c;
  } else if (h < 180) {
    g = c;
    b = x;
  } else if (h < 240) {
    g = x;
    b = c;
  } else if (h < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

export function rgbToHsv(r: number, g: number, b: number, a = 1): HSVColor {
  const rn = clamp(r, 0, 255) / 255;
  const gn = clamp(g, 0, 255) / 255;
  const bn = clamp(b, 0, 255) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  let h = 0;
  if (delta > 1e-9) {
    if (max === rn) {
      h = 60 * (((gn - bn) / delta) % 6);
    } else if (max === gn) {
      h = 60 * ((bn - rn) / delta + 2);
    } else {
      h = 60 * ((rn - gn) / delta + 4);
    }
  }
  if (h < 0) h += 360;
  return {
    h,
    s: max === 0 ? 0 : delta / max,
    v: max,
    a: clamp(a, 0, 1),
  };
}

export function hexToHsv(hex: string): HSVColor | null {
  const match = /^#?([0-9a-f]{3,8})$/i.exec(hex.trim());
  if (!match) return null;
  let digits = match[1];
  if (digits.length === 3 || digits.length === 4) {
    digits = digits
      .split('')
      .map((d) => d + d)
      .join('');
  }
  if (digits.length !== 6 && digits.length !== 8) return null;
  const r = parseInt(digits.slice(0, 2), 16);
  const g = parseInt(digits.slice(2, 4), 16);
  const b = parseInt(digits.slice(4, 6), 16);
  const a = digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1;
  return rgbToHsv(r, g, b, a);
}

export function hsvToCss(color: HSVColor): string {
  const [r, g, b] = hsvToRgb(color);
  return `rgba(${r}, ${g}, ${b}, ${Number(color.a.toFixed(4))})`;
}

export function hsvToRgbCss(color: HSVColor): string {
  const [r, g, b] = hsvToRgb(color);
  return `rgb(${r}, ${g}, ${b})`;
}

const NAMED_COLORS: Record<string, string> = {
  black: '#000000',
  white: '#ffffff',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  yellow: '#ffff00',
  cyan: '#00ffff',
  aqua: '#00ffff',
  magenta: '#ff00ff',
  fuchsia: '#ff00ff',
  gray: '#808080',
  grey: '#808080',
  silver: '#c0c0c0',
  maroon: '#800000',
  olive: '#808000',
  lime: '#00ff00',
  teal: '#008080',
  navy: '#000080',
  purple: '#800080',
  orange: '#ffa500',
  pink: '#ffc0cb',
  brown: '#a52a2a',
  gold: '#ffd700',
  transparent: '#00000000',
};

function parseRgbChannel(token: string): number {
  const t = token.trim();
  if (t.endsWith('%')) {
    return clamp((parseFloat(t) / 100) * 255, 0, 255);
  }
  return clamp(parseFloat(t), 0, 255);
}

function parseAlpha(token: string | undefined): number {
  if (token === undefined) return 1;
  const t = token.trim();
  if (t.endsWith('%')) {
    return clamp(parseFloat(t) / 100, 0, 1);
  }
  return clamp(parseFloat(t), 0, 1);
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hn = (((h % 360) + 360) % 360) / 360;
  const sn = clamp(s, 0, 1);
  const ln = clamp(l, 0, 1);
  if (sn === 0) {
    const v = Math.round(ln * 255);
    return [v, v, v];
  }
  const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
  const p = 2 * ln - q;
  const hueToRgb = (t: number): number => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [
    Math.round(hueToRgb(hn + 1 / 3) * 255),
    Math.round(hueToRgb(hn) * 255),
    Math.round(hueToRgb(hn - 1 / 3) * 255),
  ];
}

/** Parses common CSS color syntaxes used in SVG imports. */
export function parseCssColor(input: string): HSVColor | null {
  const raw = input.trim().toLowerCase();
  if (!raw || raw === 'none') return null;
  if (NAMED_COLORS[raw]) {
    return hexToHsv(NAMED_COLORS[raw]);
  }
  if (raw.startsWith('#')) {
    return hexToHsv(raw);
  }
  const fnMatch = /^(rgba?|hsla?)\((.*)\)$/.exec(raw);
  if (!fnMatch) return null;
  const fn = fnMatch[1];
  const body = fnMatch[2].trim();
  const slashParts = body.split('/');
  let components: string[];
  if (slashParts.length === 2) {
    components = slashParts[0].trim().split(/[\s,]+/).filter(Boolean);
    components.push(slashParts[1].trim());
  } else {
    components = body.split(/[\s,]+/).filter(Boolean);
  }
  if (components.length < 3) return null;
  if (fn.startsWith('rgb')) {
    const r = parseRgbChannel(components[0]);
    const g = parseRgbChannel(components[1]);
    const b = parseRgbChannel(components[2]);
    const a = parseAlpha(components[3]);
    return rgbToHsv(r, g, b, a);
  }
  const h = parseFloat(components[0]);
  const s = parseFloat(components[1]) / 100;
  const l = parseFloat(components[2]) / 100;
  const a = parseAlpha(components[3]);
  const [r, g, b] = hslToRgb(h, s, l);
  return rgbToHsv(r, g, b, a);
}

export function makeSolid(hex: string, alpha = 1): Extract<Paint, { type: 'solid' }> {
  const color = hexToHsv(hex);
  if (!color) {
    return { type: 'solid', color: { h: 0, s: 0, v: 0, a: alpha } };
  }
  color.a = alpha;
  return { type: 'solid', color };
}

export function createGradientPaint(
  type: 'linear' | 'radial',
  base?: Paint | null,
): Extract<Paint, { type: 'linear' | 'radial' }> {
  const baseColor =
    base?.type === 'solid'
      ? { ...base.color }
      : { h: 115, s: 0.6, v: 0.74, a: 1 };
  const endColor = { h: baseColor.h, s: Math.max(0, baseColor.s * 0.15), v: 1, a: baseColor.a };
  return {
    type,
    stops: [
      { color: baseColor, offset: 0 },
      { color: endColor, offset: 1 },
    ],
    angle: 90,
  };
}

export function cloneColor(color: HSVColor): HSVColor {
  return { ...color };
}

export function defaultFillColor(): HSVColor {
  return hexToHsv('#4bbc51') ?? { h: 115, s: 0.6, v: 0.74, a: 1 };
}

export const DEFAULT_PAGE_WIDTH = 1280;
export const DEFAULT_PAGE_HEIGHT = 720;

export function createDocument(
  width = DEFAULT_PAGE_WIDTH,
  height = DEFAULT_PAGE_HEIGHT,
): DocumentModel {
  const layerId = newId('layer');
  return {
    width,
    height,
    layers: [
      {
        id: layerId,
        name: 'Layer 1',
        visible: true,
        locked: false,
        objects: [],
      },
    ],
    activeLayerId: layerId,
  };
}

let idCounter = 0;

export function newId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 6)}`;
}

export function defaultBaseObject(id = newId('obj')): BaseObject {
  return {
    id,
    transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    fill: { type: 'solid', color: defaultFillColor() },
    stroke: null,
    opacity: 1,
    blur: 0,
  };
}

export function defaultStroke(paint: Paint = { type: 'solid', color: defaultFillColor() }): StrokeStyle {
  return {
    paint,
    width: 4,
    join: 'round',
    cap: 'butt',
  };
}

export function createPathObject(path: PathData, overrides: Partial<PathObject> = {}): PathObject {
  const base = defaultBaseObject();
  return {
    ...base,
    kind: 'path',
    path,
    fillRule: 'nonzero',
    ...overrides,
  };
}

export function createTextObject(text: string, overrides: Partial<TextObject> = {}): TextObject {
  const base = defaultBaseObject();
  return {
    ...base,
    kind: 'text',
    text,
    fontFamily: 'sans-serif',
    fontWeight: 700,
    fontStyle: 'normal',
    fontSize: 120,
    lineHeight: 1.15,
    letterSpacing: 0,
    fontId: null,
    ...overrides,
  };
}

export function createImageObject(
  dataUrl: string,
  width: number,
  height: number,
  mime: string,
  overrides: Partial<ImageObject> = {},
): ImageObject {
  return {
    id: newId('img'),
    transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    fill: null,
    stroke: null,
    opacity: 1,
    blur: 0,
    kind: 'image',
    dataUrl,
    width,
    height,
    mime,
    clipPath: null,
    clipRule: 'nonzero',
    ...overrides,
  };
}

export function cloneDocument(doc: DocumentModel): DocumentModel {
  return structuredClone(doc);
}

export function cloneObject<T extends SceneObject>(obj: T): T {
  return structuredClone(obj);
}

export function getAllObjects(doc: DocumentModel): SceneObject[] {
  const objects: SceneObject[] = [];
  for (const layer of doc.layers) {
    for (const obj of layer.objects) {
      objects.push(obj);
    }
  }
  return objects;
}

export function locateObject(doc: DocumentModel, id: string): ObjectLocation | null {
  for (let layerIndex = 0; layerIndex < doc.layers.length; layerIndex += 1) {
    const layer = doc.layers[layerIndex];
    const objectIndex = layer.objects.findIndex((o) => o.id === id);
    if (objectIndex >= 0) {
      return { layer, layerIndex, object: layer.objects[objectIndex], objectIndex };
    }
  }
  return null;
}

export function findObject(doc: DocumentModel, id: string): SceneObject | null {
  return locateObject(doc, id)?.object ?? null;
}

export function removeObject(doc: DocumentModel, id: string): SceneObject | null {
  const loc = locateObject(doc, id);
  if (!loc) return null;
  const [removed] = loc.layer.objects.splice(loc.objectIndex, 1);
  return removed;
}

export function getActiveLayer(doc: DocumentModel): Layer {
  const active = doc.layers.find((l) => l.id === doc.activeLayerId);
  if (active) return active;
  doc.activeLayerId = doc.layers[0].id;
  return doc.layers[0];
}

export function addObjectToActiveLayer(doc: DocumentModel, object: SceneObject): ObjectLocation {
  const layer = getActiveLayer(doc);
  layer.objects.push(object);
  return {
    layer,
    layerIndex: doc.layers.indexOf(layer),
    object,
    objectIndex: layer.objects.length - 1,
  };
}

/** Straight-line z-order index of an object across the whole document (bottom -> top). */
export function getObjectOrder(doc: DocumentModel, id: string): number | null {
  let order = 0;
  for (const layer of doc.layers) {
    for (const obj of layer.objects) {
      if (obj.id === id) return order;
      order += 1;
    }
  }
  return null;
}

export function sortObjectsByZOrder(doc: DocumentModel, ids: Iterable<string>): SceneObject[] {
  const wanted = new Set(ids);
  const result: SceneObject[] = [];
  for (const layer of doc.layers) {
    for (const obj of layer.objects) {
      if (wanted.has(obj.id)) result.push(obj);
    }
  }
  return result;
}
