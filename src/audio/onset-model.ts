import { detectDrumOnsets, type OnsetOptions } from './onset';

interface WorkerResult {
  id: number;
  type: 'result';
  times: number[];
}

interface WorkerError {
  id: number;
  type: 'error';
  message: string;
}

type WorkerResponse = WorkerResult | WorkerError;

interface Pending {
  resolve: (times: number[]) => void;
  reject: (error: Error) => void;
}

let worker: Worker | null = null;
let nextRequestId = 1;
let modelFailed = false;
let warnedFallback = false;
const pending = new Map<number, Pending>();

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./onset-model.worker.ts', import.meta.url), {
    type: 'module',
  });
  worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
    const msg = event.data;
    const req = pending.get(msg.id);
    if (!req) return;
    pending.delete(msg.id);
    if (msg.type === 'result') {
      req.resolve(msg.times);
    } else {
      req.reject(new Error(msg.message));
    }
  };
  worker.onerror = (event) => {
    const error = new Error(event.message || 'Onset model worker failed.');
    for (const req of pending.values()) req.reject(error);
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

/** Convert an AudioBuffer to the mono 44.1 kHz PCM expected by ADTOF. */
function bufferToModelInput(buffer: AudioBuffer): Float32Array {
  const channels = buffer.numberOfChannels;
  const mono = new Float32Array(buffer.length);
  for (let ch = 0; ch < channels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < buffer.length; i++) mono[i] += data[i];
  }
  if (channels > 1) {
    const inv = 1 / channels;
    for (let i = 0; i < mono.length; i++) mono[i] *= inv;
  }

  const sr = buffer.sampleRate;
  if (sr === 44100) return mono;

  const outLength = Math.max(1, Math.round((mono.length * 44100) / sr));
  const out = new Float32Array(outLength);
  const ratio = sr / 44100;
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const i0 = Math.min(mono.length - 1, Math.floor(pos));
    const i1 = Math.min(mono.length - 1, i0 + 1);
    const frac = pos - Math.floor(pos);
    out[i] = mono[i0] + (mono[i0 === mono.length - 1 ? i0 : i1] - mono[i0]) * frac;
  }
  return out;
}

async function runModel(buffer: AudioBuffer, options: OnsetOptions): Promise<number[]> {
  const sensitivity = Math.min(1, Math.max(0, options.sensitivity ?? 0.25));
  // Default (0.25) -> 0.54; higher sensitivity lowers the threshold.
  const threshold = Math.max(0.05, Math.min(0.9, 0.70 - sensitivity * 0.64));
  const samples = bufferToModelInput(buffer);
  // The MGMC page lives under /mgmc/, while public assets are at the site root.
  const modelUrl = new URL('../models/adtof_frame_rnn.onnx', document.baseURI).href;

  const w = getWorker();
  const id = nextRequestId++;
  const times = await new Promise<number[]>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try {
      w.postMessage(
        { id, type: 'detect', samples, modelUrl, threshold },
        [samples.buffer]
      );
    } catch (err) {
      pending.delete(id);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });

  const duration = buffer.duration;
  return times
    .filter(t => Number.isFinite(t) && t >= 0 && t <= duration)
    .map(t => Math.min(duration, t))
    .sort((a, b) => a - b);
}

/**
 * Detect kick/snare onsets using the ADTOF full-mix model (CC BY-NC-SA 4.0)
 * when available, falling back to the local DSP detector on any load/runtime
 * failure. The model is not perfect: treat results as suggestions.
 */
export async function detectDrumOnsetsSmart(
  buffer: AudioBuffer,
  options: OnsetOptions = {}
): Promise<number[]> {
  if (!modelFailed) {
    try {
      return await runModel(buffer, options);
    } catch (err) {
      modelFailed = true;
      if (!warnedFallback) {
        warnedFallback = true;
        console.warn('Onset model unavailable, using DSP fallback:', err);
      }
      worker?.terminate();
      worker = null;
      pending.clear();
    }
  }
  return detectDrumOnsets(buffer, options);
}
