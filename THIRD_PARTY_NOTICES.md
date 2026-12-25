# Third-party notices

## ADTOF Frame_RNN ONNX model

- File: `public/models/adtof_frame_rnn.onnx`
- Source: https://huggingface.co/thebluescreen/adtof-drums-onnx
- Upstream method: ADTOF (Automatic Drum Transcription using Open-source Frameworks)
- License: Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International
  (CC BY-NC-SA 4.0) — https://creativecommons.org/licenses/by-nc-sa/4.0/
- Runtime: `onnxruntime-web` (MIT License), bundled by Vite as `dist/assets/ort-wasm-simd-threaded-*.wasm`

This model is **non-commercial** and share-alike. Verify that its license is
acceptable for your distribution before shipping. If not, delete the ONNX file
and the app will fall back to the DSP detector in `src/audio/onset.ts`.

## 3D Text Maker libraries

- **Paper.js** (`paper` 0.17.0) — MIT License. Used for bezier path boolean operations and division.
  https://github.com/paperjs/paper.js
- **opentype.js** (`opentype.js` 2.0.2) — MIT License. Used to parse font files and extract glyph outlines for text-to-path conversion.
  https://github.com/opentypejs/opentype.js
- **ClipperLib** (`clipper-lib` 6.4.2) — Boost Software License 1.0 (BSL). Used for expanding strokes into filled paths.
  https://sourceforge.net/projects/jsclipper/
- **Vitest** (`vitest` 5.1.2) — MIT License (development/test dependency only).
  https://github.com/vitest-dev/vitest
- **Material Symbols icons** (individual SVG icons copied from `@material-symbols/svg-400` 0.51.0) — Apache License 2.0.
  https://github.com/google/material-design-icons
