import type { DocumentModel, PathData, SceneObject, TextObject } from './model';
import { buildEmbeddedFontCss, findFontEntryForText, getOpenTypeFont } from './fonts';
import { textObjectToPathData } from './geometry/text';
import {
  buildIsolatedObjectSvg,
  buildStandaloneSvg,
  getObjectBlurRegion,
  type BakedImage,
} from './render';

function collectVisibleObjects(doc: DocumentModel): SceneObject[] {
  const objects: SceneObject[] = [];
  for (const layer of doc.layers) {
    if (!layer.visible) continue;
    objects.push(...layer.objects);
  }
  return objects;
}

export async function prepareTextPathOverrides(
  doc: DocumentModel,
  onlyIds?: Set<string>,
): Promise<Map<string, PathData>> {
  const result = new Map<string, PathData>();
  for (const obj of collectVisibleObjects(doc)) {
    if (obj.kind !== 'text') continue;
    if (onlyIds && !onlyIds.has(obj.id)) continue;
    const entry = findFontEntryForText(obj);
    if (!entry) continue;
    const font = await getOpenTypeFont(entry);
    if (!font) continue;
    result.set(obj.id, textObjectToPathData(font, obj as TextObject));
  }
  return result;
}

export function collectUsedTextFamilies(doc: DocumentModel): Set<string> {
  const families = new Set<string>();
  for (const obj of collectVisibleObjects(doc)) {
    if (obj.kind === 'text') families.add(obj.fontFamily);
  }
  return families;
}

export async function rasterizeSvgToCanvas(
  svgMarkup: string,
  pixelWidth: number,
  pixelHeight: number,
): Promise<HTMLCanvasElement> {
  const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Could not rasterize SVG'));
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(pixelWidth));
    canvas.height = Math.max(1, Math.round(pixelHeight));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not create 2D canvas context');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function clampScaleForMaxDimension(
  width: number,
  height: number,
  scale: number,
  maxDimension: number,
): number {
  const maxSide = Math.max(width, height);
  if (maxSide <= 0) return scale;
  return Math.min(scale, maxDimension / maxSide);
}

export async function buildBakedImages(
  doc: DocumentModel,
  requestedScale = 2,
): Promise<Map<string, BakedImage>> {
  const baked = new Map<string, BakedImage>();
  const blurredObjects = collectVisibleObjects(doc).filter((obj) => obj.blur > 0);
  for (const obj of blurredObjects) {
    const region = getObjectBlurRegion(obj);
    const worldW = Math.max(1e-6, region.maxX - region.minX);
    const worldH = Math.max(1e-6, region.maxY - region.minY);
    const scale = clampScaleForMaxDimension(worldW, worldH, Math.max(0.1, requestedScale), 8192);
    const pixelW = Math.max(1, Math.round(worldW * scale));
    const pixelH = Math.max(1, Math.round(worldH * scale));
    let textOverrides: Map<string, PathData> | undefined;
    if (obj.kind === 'text') {
      const entry = findFontEntryForText(obj);
      if (entry) {
        const font = await getOpenTypeFont(entry);
        if (font) {
          textOverrides = new Map([[obj.id, textObjectToPathData(font, obj)]]);
        }
      }
    }
    const svg = buildIsolatedObjectSvg(
      obj,
      region,
      { blurMode: 'filter', textPathOverrides: textOverrides },
      pixelW,
      pixelH,
    );
    const canvas = await rasterizeSvgToCanvas(svg, pixelW, pixelH);
    baked.set(obj.id, {
      dataUrl: canvas.toDataURL('image/png'),
      x: region.minX,
      y: region.minY,
      width: pixelW / scale,
      height: pixelH / scale,
    });
  }
  return baked;
}

export interface ExportSvgOptions {
  blurScale?: number;
}

/**
 * Exports the document as SVG. Blurred objects are baked into embedded PNG
 * bitmaps at blurScale resolution so the blur survives in tools that do not
 * render SVG filters reliably.
 */
export async function exportSvgString(
  doc: DocumentModel,
  options: ExportSvgOptions = {},
): Promise<string> {
  const baked = await buildBakedImages(doc, options.blurScale ?? 2);
  const embeddedFontCss = buildEmbeddedFontCss(collectUsedTextFamilies(doc));
  return buildStandaloneSvg(doc, {
    blurMode: 'none',
    bakedImages: baked,
    embeddedFontCss,
  });
}

export async function exportPngBlob(doc: DocumentModel, requestedScale = 1): Promise<Blob> {
  const scale = clampScaleForMaxDimension(doc.width, doc.height, Math.max(0.05, requestedScale), 16384);
  const pixelW = Math.max(1, Math.round(doc.width * scale));
  const pixelH = Math.max(1, Math.round(doc.height * scale));
  const textOverrides = await prepareTextPathOverrides(doc);
  const embeddedFontCss = buildEmbeddedFontCss(collectUsedTextFamilies(doc));
  const svg = buildStandaloneSvg(doc, {
    blurMode: 'filter',
    textPathOverrides: textOverrides,
    embeddedFontCss,
    outputWidth: pixelW,
    outputHeight: pixelH,
  });
  const canvas = await rasterizeSvgToCanvas(svg, pixelW, pixelH);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Could not encode PNG'));
    }, 'image/png');
  });
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadTextFile(text: string, filename: string, mime: string): void {
  downloadBlob(new Blob([text], { type: mime }), filename);
}
