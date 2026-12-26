import { parse, type OpenTypeFont } from 'opentype.js';
import type { TextObject } from './model';

export interface FontEntry {
  id: string;
  family: string;
  originalFamily: string;
  fullName: string;
  postscriptName: string;
  styleName: string;
  weight: number;
  italic: boolean;
  source: 'local' | 'upload';
  localData?: LocalFontData;
  buffer?: ArrayBuffer;
  mime?: string;
}

const entries: FontEntry[] = [];
const entryById = new Map<string, FontEntry>();
const openTypeCache = new Map<string, Promise<OpenTypeFont | null>>();
let systemFontsLoaded = false;
let uploadCounter = 0;

export function normalizeWeightFromStyle(style: string): number {
  const s = style.toLowerCase();
  if (s.includes('thin') || s.includes('hairline')) return 100;
  if (s.includes('extralight') || s.includes('ultralight')) return 200;
  if (s.includes('semibold') || s.includes('demibold')) return 600;
  if (s.includes('extrabold') || s.includes('ultrabold')) return 800;
  if (s.includes('black') || s.includes('heavy')) return 900;
  if (s.includes('light')) return 300;
  if (s.includes('medium')) return 500;
  if (s.includes('bold')) return 700;
  return 400;
}

export function isItalicStyle(style: string): boolean {
  return /italic|oblique/i.test(style);
}

export function hasLoadedSystemFonts(): boolean {
  return systemFontsLoaded;
}

export function hasLocalFontAccess(): boolean {
  return typeof window !== 'undefined' && typeof window.queryLocalFonts === 'function';
}

/** Detects Chromium-based browsers (Chrome, Edge, Opera, Brave, etc.). */
export function isChromiumBrowser(userAgent?: string): boolean {
  const ua =
    userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  if (!ua) return false;
  if (/Firefox\/|FxiOS\//i.test(ua)) return false;
  return /Chrome\/|Chromium\/|CriOS\//i.test(ua);
}

export async function loadSystemFonts(): Promise<FontEntry[]> {
  if (typeof window === 'undefined' || typeof window.queryLocalFonts !== 'function') {
    throw new Error('Local Font Access is not supported in this browser. Use Chrome or Edge, or upload a font file.');
  }
  if (systemFontsLoaded) return getFontEntries();
  const fonts = await window.queryLocalFonts();
  if (fonts.length === 0) return getFontEntries();
  for (const fontData of fonts) {
    const id = `local:${fontData.postscriptName}`;
    if (entryById.has(id)) continue;
    const entry: FontEntry = {
      id,
      family: fontData.family || fontData.fullName || fontData.postscriptName,
      originalFamily: fontData.family || fontData.fullName || fontData.postscriptName,
      fullName: fontData.fullName,
      postscriptName: fontData.postscriptName,
      styleName: fontData.style || 'Regular',
      weight: normalizeWeightFromStyle(fontData.style || ''),
      italic: isItalicStyle(fontData.style || ''),
      source: 'local',
      localData: fontData,
    };
    entries.push(entry);
    entryById.set(id, entry);
  }
  systemFontsLoaded = true;
  sortEntries();
  return getFontEntries();
}

function sortEntries(): void {
  entries.sort((a, b) => {
    const fam = a.family.localeCompare(b.family);
    if (fam !== 0) return fam;
    if (a.weight !== b.weight) return a.weight - b.weight;
    return a.styleName.localeCompare(b.styleName);
  });
}

export async function uploadFontFile(file: File): Promise<FontEntry> {
  const buffer = await file.arrayBuffer();
  const ext = file.name.split('.').pop()?.toLowerCase() ?? 'ttf';
  const mime = ext === 'otf' ? 'font/otf' : ext === 'woff' ? 'font/woff' : 'font/ttf';
  let parsed: OpenTypeFont;
  try {
    parsed = parse(buffer.slice(0));
  } catch (err) {
    throw new Error(`Could not parse font file: ${err instanceof Error ? err.message : String(err)}`);
  }
  const familyName =
    parsed.getEnglishName?.('preferredFamily') ||
    parsed.getEnglishName?.('fontFamily') ||
    parsed.names?.preferredFamily?.en ||
    parsed.names?.fontFamily?.en ||
    parsed.names?.fontFamily?.zh ||
    file.name.replace(/\.[^.]+$/, '');
  const styleName =
    parsed.getEnglishName?.('preferredSubfamily') ||
    parsed.getEnglishName?.('fontSubfamily') ||
    parsed.names?.preferredSubfamily?.en ||
    parsed.names?.fontSubfamily?.en ||
    'Regular';
  uploadCounter += 1;
  const alias = `LTM ${uploadCounter} ${familyName}`.replace(/["\\]/g, '').slice(0, 64);
  try {
    const face = new FontFace(alias, buffer.slice(0));
    await face.load();
    document.fonts.add(face);
  } catch (err) {
    throw new Error(`Could not load font: ${err instanceof Error ? err.message : String(err)}`);
  }
  const entry: FontEntry = {
    id: `upload:${uploadCounter}-${file.name}`,
    family: alias,
    originalFamily: familyName,
    fullName: `${familyName} ${styleName}`,
    postscriptName: `upload-${uploadCounter}`,
    styleName,
    weight: 400,
    italic: false,
    source: 'upload',
    buffer,
    mime,
  };
  entries.push(entry);
  entryById.set(entry.id, entry);
  sortEntries();
  return entry;
}

export function getFontEntries(): FontEntry[] {
  return entries.slice();
}

export function getFontEntry(id: string): FontEntry | null {
  return entryById.get(id) ?? null;
}

export function getFontsByFamily(family: string): FontEntry[] {
  const wanted = family.toLowerCase();
  return entries.filter((e) => e.family.toLowerCase() === wanted);
}

export function getUniqueFamilies(): string[] {
  const families = new Map<string, string>();
  for (const e of entries) {
    if (!families.has(e.family)) {
      families.set(e.family, e.source === 'upload' ? e.fullName : e.family);
    }
  }
  return Array.from(families.keys()).sort((a, b) => a.localeCompare(b));
}

/** Fuzzy subsequence score for matching a query against a candidate string. */
export function fuzzyScore(query: string, candidate: string): number | null {
  const q = query.trim().toLowerCase();
  const c = candidate.toLowerCase();
  if (!q) return 0;
  if (!c) return null;
  let qi = 0;
  let score = 0;
  let lastMatch = -1;
  let consecutive = 0;
  for (let ci = 0; ci < c.length && qi < q.length; ci += 1) {
    if (c[ci] !== q[qi]) continue;
    let bonus = 1;
    if (ci === lastMatch + 1) {
      consecutive += 1;
      bonus += consecutive * 2;
    } else {
      consecutive = 0;
    }
    if (ci === 0 || /[\s\-_]/.test(c[ci - 1])) bonus += 3;
    score += bonus;
    lastMatch = ci;
    qi += 1;
  }
  if (qi < q.length) return null;
  // Prefer tighter / shorter matches when scores are close.
  score -= c.length * 0.02;
  score -= (lastMatch - q.length + 1) * 0.05;
  return score;
}

export function fuzzyFilterFonts(query: string, families: string[]): string[] {
  const trimmed = query.trim();
  if (!trimmed) return families.slice();
  const scored: Array<{ family: string; score: number }> = [];
  for (const family of families) {
    const score = fuzzyScore(trimmed, family);
    if (score !== null) scored.push({ family, score });
  }
  scored.sort((a, b) => b.score - a.score || a.family.localeCompare(b.family));
  return scored.map((item) => item.family);
}

export function findFontEntryForText(
  obj: Pick<TextObject, 'fontId' | 'fontFamily' | 'fontWeight' | 'fontStyle'>,
): FontEntry | null {
  if (obj.fontId) {
    const direct = entryById.get(obj.fontId);
    if (direct) return direct;
  }
  const wantedFamily = obj.fontFamily.toLowerCase();
  const candidates = entries.filter((e) => e.family.toLowerCase() === wantedFamily);
  if (candidates.length === 0) return null;
  const wantItalic = obj.fontStyle === 'italic';
  let best = candidates[0];
  let bestScore = Infinity;
  for (const c of candidates) {
    const score = Math.abs(c.weight - obj.fontWeight) + (c.italic === wantItalic ? 0 : 500);
    if (score < bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

export async function getOpenTypeFont(entry: FontEntry): Promise<OpenTypeFont | null> {
  const cached = openTypeCache.get(entry.id);
  if (cached) return cached;
  const promise = (async (): Promise<OpenTypeFont | null> => {
    try {
      let buffer = entry.buffer;
      if (!buffer && entry.localData) {
        const blob = await entry.localData.blob();
        buffer = await blob.arrayBuffer();
        entry.buffer = buffer;
      }
      if (!buffer) return null;
      return parse(buffer.slice(0));
    } catch (err) {
      console.error('Failed to parse font', entry.family, err);
      return null;
    }
  })();
  openTypeCache.set(entry.id, promise);
  return promise;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function buildEmbeddedFontCss(families: Set<string>): string {
  const rules: string[] = [];
  for (const e of entries) {
    if (e.source !== 'upload' || !e.buffer || !families.has(e.family)) continue;
    const b64 = arrayBufferToBase64(e.buffer);
    const mime = e.mime || 'font/ttf';
    rules.push(
      `@font-face{font-family:"${e.family.replace(/"/g, '\\"')}";src:url(data:${mime};base64,${b64});}`,
    );
  }
  return rules.join('\n');
}

export function resetFontRegistryForTests(): void {
  entries.length = 0;
  entryById.clear();
  openTypeCache.clear();
  systemFontsLoaded = false;
  uploadCounter = 0;
}
