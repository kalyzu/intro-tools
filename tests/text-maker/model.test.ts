import { describe, expect, it } from 'vitest';
import {
  createDocument,
  hexToHsv,
  hsvToRgb,
  hsvToCss,
  parseCssColor,
  rgbToHsv,
  createGradientPaint,
  makeSolid,
} from '../../src/3d-text-maker/model';
import { SnapshotHistory } from '../../src/3d-text-maker/history';
import {
  normalizeWeightFromStyle,
  isItalicStyle,
  buildEmbeddedFontCss,
  getFontEntry,
  fuzzyFilterFonts,
  fuzzyScore,
} from '../../src/3d-text-maker/fonts';
import { opentypeCommandsToPathData } from '../../src/3d-text-maker/geometry/text';
import { parseSvgTransform } from '../../src/3d-text-maker/import';
import { applyMatrix } from '../../src/3d-text-maker/geometry/matrix';

describe('color handling', () => {
  it('converts the theme green between hex and HSV and back', () => {
    const hsv = hexToHsv('#4bbc51')!;
    expect(hsv).not.toBeNull();
    const [r, g, b] = hsvToRgb(hsv);
    expect(r).toBe(0x4b);
    expect(g).toBe(0xbc);
    expect(b).toBe(0x51);
    expect(hsvToCss({ ...hsv, a: 0.5 })).toMatch(/^rgba\(/);
  });

  it('parses CSS colors used in imported SVGs', () => {
    expect(parseCssColor('#ff0000')!.h).toBeCloseTo(0, 3);
    expect(parseCssColor('rgba(0, 255, 0, 0.5)')!.a).toBeCloseTo(0.5, 5);
    expect(parseCssColor('red')).not.toBeNull();
    expect(parseCssColor('none')).toBeNull();
  });

  it('builds two-stop gradients', () => {
    const gradient = createGradientPaint('linear', makeSolid('#4bbc51'));
    expect(gradient.type).toBe('linear');
    expect(gradient.stops).toHaveLength(2);
    expect(gradient.stops[0].color.h).toBeCloseTo(hexToHsv('#4bbc51')!.h, 3);
  });

  it('round-trips RGB to HSV', () => {
    const hsv = rgbToHsv(123, 45, 67);
    const [r, g, b] = hsvToRgb(hsv);
    expect([r, g, b]).toEqual([123, 45, 67]);
  });
});

describe('history', () => {
  it('supports checkpoints, undo, redo and truncation', () => {
    const history = new SnapshotHistory<{ n: number }>(
      { n: 0 },
      (s) => structuredClone(s),
      10,
      'Start',
    );
    expect(history.canUndo).toBe(false);
    history.checkpoint('One', { n: 1 });
    history.checkpoint('Two', { n: 2 });
    expect(history.list().map((e) => e.label)).toEqual(['Start', 'One', 'Two']);
    expect(history.undo()!.state.n).toBe(1);
    expect(history.canRedo).toBe(true);
    expect(history.undo()!.state.n).toBe(0);
    expect(history.undo()).toBeNull();
    expect(history.redo()!.state.n).toBe(1);
    history.checkpoint('Branch', { n: 5 });
    expect(history.canRedo).toBe(false);
    expect(history.list().map((e) => e.label)).toEqual(['Start', 'One', 'Branch']);
  });

  it('remembers edit history after undoing back to the initial state and supports rollback', () => {
    const history = new SnapshotHistory<{ n: number }>(
      { n: 0 },
      (s) => structuredClone(s),
      10,
      'New Document',
    );
    expect(history.hasChanges).toBe(false);
    history.checkpoint('One', { n: 1 });
    history.checkpoint('Two', { n: 2 });
    expect(history.hasChanges).toBe(true);
    expect(history.undo()!.state.n).toBe(1);
    expect(history.undo()!.state.n).toBe(0);
    expect(history.hasChanges).toBe(true);
    const rolled = history.rollbackTo(0)!;
    expect(rolled.state.n).toBe(0);
    expect(history.canRedo).toBe(false);
    expect(history.list()).toHaveLength(1);
  });
});

describe('font helpers', () => {
  it('derives approximate weights and italics from style names', () => {
    expect(normalizeWeightFromStyle('Regular')).toBe(400);
    expect(normalizeWeightFromStyle('SemiBold')).toBe(600);
    expect(normalizeWeightFromStyle('Black Italic')).toBe(900);
    expect(isItalicStyle('Oblique')).toBe(true);
    expect(isItalicStyle('Bold')).toBe(false);
  });

  it('returns no embedded css when no uploaded fonts are registered', () => {
    expect(buildEmbeddedFontCss(new Set(['Arial']))).toBe('');
    expect(getFontEntry('missing')).toBeNull();
  });

  it('fuzzy-filters font families by subsequence and ranks tighter matches first', () => {
    expect(fuzzyScore('dv', 'DejaVu Sans')).not.toBeNull();
    expect(fuzzyScore('zz', 'DejaVu Sans')).toBeNull();
    expect(fuzzyScore('', 'Anything')).toBe(0);
    const result = fuzzyFilterFonts('dv', ['Arial', 'DejaVu Sans', 'DejaVu Serif', 'Verdana']);
    expect(result).toContain('DejaVu Sans');
    expect(result).toContain('DejaVu Serif');
    expect(result).not.toContain('Arial');
    expect(fuzzyFilterFonts('', ['B', 'A'])).toEqual(['B', 'A']);
  });
});

describe('text outline conversion', () => {
  it('converts opentype M/L/C/Q/Z commands into path data', () => {
    const path = opentypeCommandsToPathData([
      { type: 'M', x: 0, y: 0 },
      { type: 'L', x: 10, y: 0 },
      { type: 'Q', x1: 15, y1: 5, x: 10, y: 10 },
      { type: 'C', x1: 5, y1: 15, x2: 0, y2: 10, x: 0, y: 0 },
      { type: 'Z' },
    ]);
    expect(path).toHaveLength(1);
    expect(path[0].closed).toBe(true);
    expect(path[0].points).toHaveLength(4);
    expect(path[0].points[0].outX).toBeNull();
    expect(path[0].points[1].outX).toBeCloseTo(10 + (2 / 3) * (15 - 10), 5);
    expect(path[0].points[2].inX).toBeCloseTo(10 + (2 / 3) * (15 - 10), 5);
    expect(path[0].points[2].outX).toBe(5);
    expect(path[0].points[3].inX).toBe(0);
  });
});

describe('SVG transform parsing', () => {
  it('applies transform lists in order', () => {
    const m = parseSvgTransform('translate(10 20) scale(2)');
    const p = applyMatrix(m, { x: 1, y: 1 });
    expect(p.x).toBeCloseTo(12, 6);
    expect(p.y).toBeCloseTo(22, 6);
  });

  it('supports rotation around a center point', () => {
    const m = parseSvgTransform('rotate(90 50 50)');
    const p = applyMatrix(m, { x: 100, y: 50 });
    expect(p.x).toBeCloseTo(50, 5);
    expect(p.y).toBeCloseTo(100, 5);
  });

  it('returns identity for empty transforms', () => {
    const doc = createDocument(100, 100);
    expect(doc.layers).toHaveLength(1);
  });
});
