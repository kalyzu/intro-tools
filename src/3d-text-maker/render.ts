import type {
  DocumentModel,
  HSVColor,
  Paint,
  PathData,
  SceneObject,
} from './model';
import { hsvToRgb } from './model';
import { formatNumber, matrixToSvg, transformBounds, type Bounds } from './geometry/matrix';
import { pathToD } from './geometry/path';
import { getObjectLocalBounds } from './geometry/bounds';
import { cssFontFamily } from './geometry/text';

export interface BakedImage {
  dataUrl: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SvgBuildOptions {
  blurMode?: 'filter' | 'none';
  textPathOverrides?: Map<string, PathData>;
  bakedImages?: Map<string, BakedImage>;
  includePageChrome?: boolean;
  embeddedFontCss?: string;
  outputWidth?: number;
  outputHeight?: number;
  hiddenObjectIds?: Set<string>;
}

interface RenderContext {
  defs: string[];
  defsSeen: Set<string>;
  blurMode: 'filter' | 'none';
  textPathOverrides?: Map<string, PathData>;
  bakedImages?: Map<string, BakedImage>;
  hiddenObjectIds?: Set<string>;
}

export function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function escapeXmlAttr(value: string): string {
  return escapeXmlText(value).replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function sanitizeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function rgbString(color: HSVColor): string {
  const [r, g, b] = hsvToRgb(color);
  return `rgb(${r}, ${g}, ${b})`;
}

function rgbHexOrRgbAttr(color: HSVColor): { value: string; opacity: number } {
  return { value: rgbString(color), opacity: color.a };
}

function gradientDef(
  paint: Extract<Paint, { type: 'linear' | 'radial' }>,
  id: string,
): string {
  const stops = paint.stops
    .map((stop) => {
      const rgb = rgbString(stop.color);
      const opacityAttr =
        stop.color.a < 0.999 ? ` stop-opacity="${formatNumber(stop.color.a)}"` : '';
      return `<stop offset="${formatNumber(stop.offset * 100)}%" stop-color="${rgb}"${opacityAttr}/>`;
    })
    .join('');
  if (paint.type === 'linear') {
    const rad = (paint.angle * Math.PI) / 180;
    const dx = Math.cos(rad);
    const dy = Math.sin(rad);
    const half = (Math.abs(dx) + Math.abs(dy)) / 2;
    const x1 = 0.5 - dx * half;
    const y1 = 0.5 - dy * half;
    const x2 = 0.5 + dx * half;
    const y2 = 0.5 + dy * half;
    return `<linearGradient id="${id}" x1="${formatNumber(x1)}" y1="${formatNumber(y1)}" x2="${formatNumber(x2)}" y2="${formatNumber(y2)}">${stops}</linearGradient>`;
  }
  return `<radialGradient id="${id}" cx="0.5" cy="0.5" r="0.5" fx="0.5" fy="0.5">${stops}</radialGradient>`;
}

function resolvePaint(
  paint: Paint | null,
  kind: 'fill' | 'stroke',
  obj: SceneObject,
  ctx: RenderContext,
): { value: string; opacity: number } | null {
  if (!paint) return null;
  if (paint.type === 'solid') {
    return rgbHexOrRgbAttr(paint.color);
  }
  const id = sanitizeId(`grad-${obj.id}-${kind}`);
  if (!ctx.defsSeen.has(id)) {
    ctx.defsSeen.add(id);
    ctx.defs.push(gradientDef(paint, id));
  }
  return { value: `url(#${id})`, opacity: 1 };
}

function paintStyleAttributes(
  obj: SceneObject,
  ctx: RenderContext,
  tag: 'fill' | 'stroke',
): string {
  const parts: string[] = [];
  const paint = tag === 'fill' ? obj.fill : obj.stroke?.paint ?? null;
  const resolved = resolvePaint(paint, tag, obj, ctx);
  if (!resolved) {
    if (tag === 'fill') parts.push('fill="none"');
    else parts.push('stroke="none"');
  } else {
    parts.push(`${tag}="${escapeXmlAttr(resolved.value)}"`);
    if (resolved.opacity < 0.999) {
      parts.push(`${tag}-opacity="${formatNumber(resolved.opacity)}"`);
    }
  }
  if (tag === 'stroke' && obj.stroke) {
    parts.push(`stroke-width="${formatNumber(obj.stroke.width)}"`);
    parts.push(`stroke-linejoin="${obj.stroke.join}"`);
    parts.push(`stroke-linecap="${obj.stroke.cap}"`);
  }
  return parts.join(' ');
}

function renderPathContent(
  path: PathData,
  fillRule: 'nonzero' | 'evenodd',
  obj: SceneObject,
  ctx: RenderContext,
): string {
  const parts = [`d="${escapeXmlAttr(pathToD(path))}"`];
  if (fillRule === 'evenodd') parts.push('fill-rule="evenodd"');
  parts.push(paintStyleAttributes(obj, ctx, 'fill'));
  parts.push(paintStyleAttributes(obj, ctx, 'stroke'));
  return `<path ${parts.join(' ')}/>`;
}

function ensureBlurFilter(obj: SceneObject, ctx: RenderContext): string | null {
  if (obj.blur <= 0 || ctx.blurMode === 'none') return null;
  const id = sanitizeId(`blur-${obj.id}`);
  if (!ctx.defsSeen.has(id)) {
    ctx.defsSeen.add(id);
    const local = getObjectLocalBounds(obj, true);
    const margin = obj.blur * 3 + 2;
    const x = local.minX - margin;
    const y = local.minY - margin;
    const width = Math.max(1, local.maxX - local.minX + margin * 2);
    const height = Math.max(1, local.maxY - local.minY + margin * 2);
    ctx.defs.push(
      `<filter id="${id}" filterUnits="userSpaceOnUse" x="${formatNumber(x)}" y="${formatNumber(y)}" width="${formatNumber(width)}" height="${formatNumber(height)}" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="${formatNumber(obj.blur)}"/></filter>`,
    );
  }
  return id;
}

function isIdentityTransform(obj: SceneObject): boolean {
  const m = obj.transform;
  return m.a === 1 && m.b === 0 && m.c === 0 && m.d === 1 && m.e === 0 && m.f === 0;
}

function renderObjectMarkup(obj: SceneObject, ctx: RenderContext): string {
  if (ctx.hiddenObjectIds?.has(obj.id)) return '';
  const baked = ctx.bakedImages?.get(obj.id);
  if (baked) {
    return `<image x="${formatNumber(baked.x)}" y="${formatNumber(baked.y)}" width="${formatNumber(baked.width)}" height="${formatNumber(baked.height)}" href="${escapeXmlAttr(baked.dataUrl)}" preserveAspectRatio="none"/>`;
  }

  let content: string;
  if (obj.kind === 'path') {
    content = renderPathContent(obj.path, obj.fillRule, obj, ctx);
  } else if (obj.kind === 'text') {
    const override = ctx.textPathOverrides?.get(obj.id);
    if (override) {
      content = renderPathContent(override, 'nonzero', obj, ctx);
    } else {
      const attrs: string[] = [
        `font-family="${escapeXmlAttr(cssFontFamily(obj.fontFamily))}"`,
        `font-size="${formatNumber(obj.fontSize)}"`,
        `font-weight="${obj.fontWeight}"`,
        `font-style="${obj.fontStyle}"`,
      ];
      if (obj.letterSpacing !== 0) {
        attrs.push(`letter-spacing="${formatNumber(obj.letterSpacing)}"`);
      }
      attrs.push(paintStyleAttributes(obj, ctx, 'fill'));
      attrs.push(paintStyleAttributes(obj, ctx, 'stroke'));
      const lines = obj.text.split('\n');
      const tspans = lines
        .map((line, i) => {
          const y = formatNumber(i * obj.fontSize * obj.lineHeight);
          return `<tspan x="0" y="${y}">${escapeXmlText(line) || ' '}</tspan>`;
        })
        .join('');
      content = `<text ${attrs.join(' ')} xml:space="preserve">${tspans}</text>`;
    }
  } else {
    let image = `<image x="0" y="0" width="${formatNumber(obj.width)}" height="${formatNumber(obj.height)}" href="${escapeXmlAttr(obj.dataUrl)}" preserveAspectRatio="none"/>`;
    if (obj.clipPath && obj.clipPath.length > 0) {
      const clipId = sanitizeId(`clip-${obj.id}`);
      if (!ctx.defsSeen.has(clipId)) {
        ctx.defsSeen.add(clipId);
        const clipRule = obj.clipRule === 'evenodd' ? ' clip-rule="evenodd"' : '';
        ctx.defs.push(
          `<clipPath id="${clipId}" clipPathUnits="userSpaceOnUse"><path d="${escapeXmlAttr(pathToD(obj.clipPath))}"${clipRule}/></clipPath>`,
        );
      }
      image = `<g clip-path="url(#${clipId})">${image}</g>`;
    }
    content = image;
  }

  const groupAttrs: string[] = [`id="obj-${sanitizeId(obj.id)}"`];
  if (!isIdentityTransform(obj)) {
    groupAttrs.push(`transform="${matrixToSvg(obj.transform)}"`);
  }
  if (obj.opacity < 0.999) {
    groupAttrs.push(`opacity="${formatNumber(obj.opacity)}"`);
  }
  const filterId = ensureBlurFilter(obj, ctx);
  if (filterId) {
    groupAttrs.push(`filter="url(#${filterId})"`);
  }
  return `<g ${groupAttrs.join(' ')}>${content}</g>`;
}

function layerMarkup(
  doc: DocumentModel,
  layerIndex: number,
  ctx: RenderContext,
  onlyObjectIds?: Set<string>,
): string {
  const layer = doc.layers[layerIndex];
  if (!layer.visible) return '';
  const parts: string[] = [];
  for (const obj of layer.objects) {
    if (onlyObjectIds && !onlyObjectIds.has(obj.id)) continue;
    parts.push(renderObjectMarkup(obj, ctx));
  }
  if (parts.length === 0 && !onlyObjectIds) {
    return `<g id="layer-${sanitizeId(layer.id)}"></g>`;
  }
  return `<g id="layer-${sanitizeId(layer.id)}">${parts.join('')}</g>`;
}

function createContext(options: SvgBuildOptions): RenderContext {
  return {
    defs: [],
    defsSeen: new Set(),
    blurMode: options.blurMode ?? 'filter',
    textPathOverrides: options.textPathOverrides,
    bakedImages: options.bakedImages,
    hiddenObjectIds: options.hiddenObjectIds,
  };
}

function defsMarkup(ctx: RenderContext, extraCss?: string): string {
  const parts = [...ctx.defs];
  if (extraCss) parts.push(`<style>${escapeXmlText(extraCss)}</style>`);
  return parts.length > 0 ? `<defs>${parts.join('')}</defs>` : '';
}

/** Builds inner SVG markup (defs + page preview + layers) for the live scene SVG. */
export function buildSceneMarkup(doc: DocumentModel, options: SvgBuildOptions = {}): string {
  const ctx = createContext(options);
  const layers: string[] = [];
  for (let i = 0; i < doc.layers.length; i += 1) {
    layers.push(layerMarkup(doc, i, ctx));
  }
  let chrome = '';
  if (options.includePageChrome) {
    const pattern =
      '<pattern id="page-checker" patternUnits="userSpaceOnUse" width="16" height="16">' +
      '<rect width="16" height="16" fill="#252a30"/>' +
      '<rect width="8" height="8" fill="#1c2025"/>' +
      '<rect x="8" y="8" width="8" height="8" fill="#1c2025"/>' +
      '</pattern>';
    if (!ctx.defsSeen.has('page-checker')) {
      ctx.defsSeen.add('page-checker');
      ctx.defs.push(pattern);
    }
    chrome = `<rect x="0" y="0" width="${formatNumber(doc.width)}" height="${formatNumber(doc.height)}" fill="url(#page-checker)"/>`;
  }
  return `${defsMarkup(ctx, options.embeddedFontCss)}${chrome}${layers.join('')}`;
}

/** Builds a complete standalone SVG document string for the whole page. */
export function buildStandaloneSvg(doc: DocumentModel, options: SvgBuildOptions = {}): string {
  const ctx = createContext(options);
  const layers: string[] = [];
  for (let i = 0; i < doc.layers.length; i += 1) {
    layers.push(layerMarkup(doc, i, ctx));
  }
  const defs = defsMarkup(ctx, options.embeddedFontCss);
  const outW = options.outputWidth ?? doc.width;
  const outH = options.outputHeight ?? doc.height;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${formatNumber(outW)}" height="${formatNumber(outH)}" viewBox="0 0 ${formatNumber(doc.width)} ${formatNumber(doc.height)}">` +
    `${defs}${layers.join('')}</svg>`
  );
}

/** Builds an isolated SVG whose viewBox is a page-space region containing one object. */
export function buildIsolatedObjectSvg(
  obj: SceneObject,
  region: Bounds,
  options: SvgBuildOptions = {},
  pixelWidth: number,
  pixelHeight: number,
): string {
  const ctx = createContext({ ...options, bakedImages: undefined });
  const markup = renderObjectMarkup(obj, ctx);
  const defs = defsMarkup(ctx, options.embeddedFontCss);
  const w = region.maxX - region.minX;
  const h = region.maxY - region.minY;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.max(1, Math.round(pixelWidth))}" height="${Math.max(1, Math.round(pixelHeight))}" viewBox="${formatNumber(region.minX)} ${formatNumber(region.minY)} ${formatNumber(w)} ${formatNumber(h)}">` +
    `${defs}${markup}</svg>`
  );
}

/** Computes the page-space bounds of an object including its blur halo. */
export function getObjectBlurRegion(obj: SceneObject): Bounds {
  const local = getObjectLocalBounds(obj, true);
  const margin = obj.blur > 0 ? obj.blur * 3 + 2 : 2;
  const expanded: Bounds = {
    minX: local.minX - margin,
    minY: local.minY - margin,
    maxX: local.maxX + margin,
    maxY: local.maxY + margin,
  };
  return transformBounds(expanded, obj.transform);
}
