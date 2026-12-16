import * as ort from 'onnxruntime-web/wasm';

interface DetectRequest {
  id: number;
  type: 'detect';
  samples: Float32Array;
  modelUrl: string;
  threshold: number;
}

type DetectResponse =
  | { id: number; type: 'result'; times: number[] }
  | { id: number; type: 'error'; message: string };

let sessionPromise: Promise<ort.InferenceSession> | null = null;
let sessionKey = '';

function getSession(modelUrl: string): Promise<ort.InferenceSession> {
  if (!sessionPromise || sessionKey !== modelUrl) {
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    sessionKey = modelUrl;
    sessionPromise = ort.InferenceSession.create(modelUrl, {
      executionProviders: ['wasm'],
    });
  }
  return sessionPromise;
}

/**
 * ADTOF Frame_RNN outputs 5 activations at 100 Hz: [BD, SD, HH, TT, CY].
 * For "kick or snare" we take max(BD, SD) and apply the same peak-picking
 * scheme used for the model's evaluation (local-max + local-average gate).
 */
function pickPeaks(z: Float32Array, threshold: number): number[] {
  const n = z.length;
  const outIdx: number[] = [];
  const outVal: number[] = [];
  for (let i = 0; i < n; i++) {
    const v = z[i];
    if (v < threshold) continue;

    let localMax = v;
    const lo = Math.max(0, i - 2);
    const hi = Math.min(n, i + 2); // post_max = 1
    for (let k = lo; k < hi; k++) {
      if (z[k] > localMax) localMax = z[k];
    }
    if (v < localMax) continue;
    if (i > 0 && v === z[i - 1]) continue;

    let sum = 0;
    let count = 0;
    const avgLo = Math.max(0, i - 10);
    for (let k = avgLo; k <= i; k++) {
      sum += z[k];
      count++;
    }
    if (v < sum / count + threshold) continue;

    if (outIdx.length === 0 || i - outIdx[outIdx.length - 1] > 2) {
      outIdx.push(i);
      outVal.push(v);
    } else if (v > outVal[outVal.length - 1]) {
      outIdx[outIdx.length - 1] = i;
      outVal[outVal.length - 1] = v;
    }
  }
  // Frame i maps to i * 0.01 s (the model runs at 100 Hz). Do not add a
  // frame offset: against the waveform attack the peak is already unbiased,
  // and adding +10 ms placed markers slightly after the true onset start.
  return outIdx.map(i => i * 0.01);
}

self.onmessage = async (event: MessageEvent<DetectRequest>) => {
  const msg = event.data;
  if (!msg || msg.type !== 'detect') return;
  try {
    const session = await getSession(msg.modelUrl);
    const inputName = session.inputNames[0];
    const input = new ort.Tensor('float32', msg.samples, [1, msg.samples.length]);
    const outputs = await session.run({ [inputName]: input });
    const activation = outputs[session.outputNames[0]] ?? Object.values(outputs)[0];
    const dims = activation.dims;
    const data = activation.data as Float32Array;

    if (dims.length !== 3) {
      throw new Error(`Unexpected ADTOF activation shape: ${dims.join('x')}`);
    }
    // Actual export is [1, T, 5] (frames, classes); also tolerate [1, 5, T].
    let frameMajor: boolean;
    if (dims[2] === 5) frameMajor = true;
    else if (dims[1] === 5) frameMajor = false;
    else frameMajor = dims[2] <= dims[1];

    const frames = frameMajor ? dims[1] : dims[2];
    const classes = frameMajor ? dims[2] : dims[1];
    if (classes < 2) throw new Error(`Unexpected ADTOF class count: ${classes}`);

    const combined = new Float32Array(frames);
    for (let t = 0; t < frames; t++) {
      const bd = frameMajor ? data[t * classes] : data[t];
      const sd = frameMajor ? data[t * classes + 1] : data[t + frames];
      combined[t] = Math.max(bd, sd);
    }

    const times = pickPeaks(combined, msg.threshold);
    const response: DetectResponse = { id: msg.id, type: 'result', times };
    self.postMessage(response);
  } catch (err) {
    const response: DetectResponse = {
      id: msg.id,
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(response);
  }
};
