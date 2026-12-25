declare module 'opentype.js' {
  export interface OpenTypeCommand {
    type: 'M' | 'L' | 'C' | 'Q' | 'Z';
    x?: number;
    y?: number;
    x1?: number;
    y1?: number;
    x2?: number;
    y2?: number;
  }

  export interface OpenTypePath {
    commands: OpenTypeCommand[];
  }

  export interface GlyphRenderOptions {
    kerning?: boolean;
    letterSpacing?: number;
    tracking?: number;
    features?: Record<string, boolean>;
    hinting?: boolean;
  }

  export interface OpenTypeFont {
    names: {
      fontFamily?: Record<string, string>;
      fullName?: Record<string, string>;
      fontSubfamily?: Record<string, string>;
      preferredFamily?: Record<string, string>;
      preferredSubfamily?: Record<string, string>;
    };
    unitsPerEm: number;
    ascender: number;
    descender: number;
    getPath(
      text: string,
      x?: number,
      y?: number,
      fontSize?: number,
      options?: GlyphRenderOptions,
    ): OpenTypePath;
    getAdvanceWidth(text: string, fontSize?: number, options?: GlyphRenderOptions): number;
    getEnglishName?(name: string): string | undefined;
  }

  export function parse(buffer: ArrayBuffer, options?: Record<string, unknown>): OpenTypeFont;
}
