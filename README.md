# Intro tools

A collection of tools for motion graphics.

There are currently 2 tools:

### 3D Text Maker

An in-browser SVG editor for creating intro text. It runs locally and exports SVG / PNG.

- Editable canvas with pan, zoom, page size in pixels, selection handles, and node/curve editing
- Path-based shapes (rectangles, ellipses, polygons), text objects with in-canvas and sidebar editing, system-font access and text-to-path conversion, and raster/SVG import
- Layers panel showing every object and path directly with selection, multi-select, drag reordering, and PgUp/PgDn/Home/End stacking shortcuts; copy/cut/paste in place, undo/redo history with jump-to-state, and alignment to selection or page
- HSV fill/stroke picker, two-color linear/radial gradients, sharp/rounded strokes, and blur (baked to embedded bitmaps in SVG export)
- Boolean operations (union, difference, intersect, exclude, divide), break apart / split at nodes, and stroke-to-path
- Image masking by path, extrusion between two paths (lines / polygons / follow curves), and radial zoom-blur glow bitmap generation as toolbar tools
- Envelope deformation with four independently curvable sides and a four-corner perspective tool; every warp adjustment is an undoable history step

System font enumeration and text-to-path outlines use Chromium's Local Font Access API (`queryLocalFonts`), which prompts for permission. In other browsers you can type an installed font family name or upload a `.ttf` / `.otf` / `.woff` font file. See `THIRD_PARTY_NOTICES.md` for library licenses.

### MGMC

Motion Graphics Music Cutter (MGMC) is a small in-browser tool to cut music for motion graphics. It runs entirely locally — your audio never leaves your machine.

### Backstory

This was made because I found myself in a time-consuming state of using FL Studio for lowpass, and Scratch to measure the timestamps. I realized this was a bad workflow, and made this.

### How to use

**Trim**

Import any browser-supported audio format (WAV, MP3, OGG, FLAC, AAC). Drag blue handles on the waveform to set start and end trim points. All other steps use only on the trimmed region.

**Low-Pass Filter**

Draw a cutoff automation curve over time with:

- Draggable points (click and drag to reposition)
- Quadratic bezier control handles (click the curve between points, drag to bend)
- Right-click to toggle between smooth and linear interpolation
- Double-click to add new points
- Delete/Backspace to remove selected points
- Scroll to zoom
- 12, 24, or 48 dB/octave slope options

The filter uses Web Audio API with overlapping exponential ramps to eliminate clicks and pops during playback and export.

**Keyframes**

Double-click the waveform or press <kbd>A</kbd> to place a marker. Drag to align precisely with drum beats. Delete markers with the Delete key.

### Export

- **Export MP3** — downloads the trimmed and filtered clip as a 192 kbps MP3 file, with a progress bar while it renders and encodes
- **Export Timestamps** — downloads marker times as a plain text file (one timestamp per line, in seconds)

## Contribution

Contribution is welcome in the form of issues and pull requests.

**Development**

```bash
npm install
npm run dev      # Development server at http://localhost:5173 (MGMC at /mgmc/, 3D Text Maker at /3d-text-maker/)
npm run build    # Production build in dist/
npm test         # Geometry/model unit tests (Vitest)
```

**Tech Stack**

- Vanilla TypeScript
- Vite
- Web Audio API (AudioContext, OfflineAudioContext, BiquadFilterNode)
- Canvas 2D + SVG DOM for waveform, automation, and vector rendering
- MP3 encoding via [`@breezystack/lamejs`](https://www.npmjs.com/package/@breezystack/lamejs) in a Web Worker
- 3D Text Maker geometry/text libraries: `paper`, `opentype.js`, `clipper-lib`
- Icons: self-hosted Material Symbols SVGs (`src/material-icons/`)
- Tests: `vitest`

**Disclaimer**

This project was built with the use of AI.
