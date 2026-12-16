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
