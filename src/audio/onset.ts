// Bass/snare onset detection – no classification, hi-hats ignored
// Vanilla TS, no external deps, fixed-size windows
// Design: 2-band (low 30-160Hz, mid 100-4000Hz) log-energy flux, weighted, detrended, adaptive threshold
//
// Note: this is a best-effort heuristic on a full mix. It cannot reliably tell
// a kick/snare from a bass note, synth pluck, vocal consonant or cymbal that
// has similar band energy. Use it as a suggestion layer, not ground truth.

export interface OnsetOptions {
  sensitivity?: number; // 0..1, higher = more sensitive (more false positives). Default 0.25
  minGapSec?: number; // minimum inter-onset, default 0.20
}

export function detectDrumOnsets(
  buffer: AudioBuffer,
  options: OnsetOptions = {}
): number[] {
  const sensitivity = Math.min(1, Math.max(0, options.sensitivity ?? 0.25));
  const minGapSec = Math.max(0.03, options.minGapSec ?? 0.2);

  // Higher sensitivity -> lower absolute floor on the detrended flux.
  const offset = Math.max(0.02, 0.11 - sensitivity * 0.16);

  const sr = buffer.sampleRate;
  const N = 2048;
  const hop = 256;
  const nFrames = Math.max(1, 1 + Math.floor((buffer.length - N) / hop));
  const times = new Float64Array(nFrames);
  const sumSqLow = new Float64Array(nFrames);
  const sumSqMid = new Float64Array(nFrames);

  // Process each channel separately and sum powers instead of averaging the
  // waveforms first: averaging can cancel out-of-phase bass/kick content.
  const channels = buffer.numberOfChannels;
  for (let ch = 0; ch < channels; ch++) {
    const mono = buffer.getChannelData(ch) as Float32Array;
    // Low band 30-160Hz for kick; mid band 100-4000Hz for snare body/noise.
    // The 30Hz high-pass avoids DC/rumble, the 4kHz low-pass rejects most hats.
    const low = applyBandpass(mono, 30, 160, sr);
    const mid = applyBandpass(mono, 100, 4000, sr);

    for (let i = 0; i < nFrames; i++) {
      const start = i * hop;
      let sLow = 0;
      let sMid = 0;
      for (let j = 0; j < N; j++) {
        const idx = start + j;
        if (idx >= mono.length) break;
        const lv = low[idx];
        const mv = mid[idx];
        sLow += lv * lv;
        sMid += mv * mv;
      }
      sumSqLow[i] += sLow;
      sumSqMid[i] += sMid;
    }
  }

  const rmsLow = new Float64Array(nFrames);
  const rmsMid = new Float64Array(nFrames);
  const denom = N * Math.max(1, channels);
  for (let i = 0; i < nFrames; i++) {
    rmsLow[i] = Math.sqrt(sumSqLow[i] / denom + 1e-12);
    rmsMid[i] = Math.sqrt(sumSqMid[i] / denom + 1e-12);
    times[i] = (i * hop + N / 2) / sr;
  }

  const logELow = new Float64Array(nFrames);
  const logEMid = new Float64Array(nFrames);
  for (let i = 0; i < nFrames; i++) {
    logELow[i] = Math.log(rmsLow[i] + 1e-9);
    logEMid[i] = Math.log(rmsMid[i] + 1e-9);
  }

  const fluxLow = new Float64Array(nFrames);
  const fluxMid = new Float64Array(nFrames);
  for (let i = 1; i < nFrames; i++) {
    fluxLow[i] = Math.max(0, logELow[i] - logELow[i - 1]);
    fluxMid[i] = Math.max(0, logEMid[i] - logEMid[i - 1]);
  }

  const wLow = 0.3;
  const flux = new Float64Array(nFrames);
  for (let i = 0; i < nFrames; i++) {
    flux[i] = wLow * fluxLow[i] + (1 - wLow) * fluxMid[i];
  }

  // Detrend: subtract median filter (17 ~ 0.1s)
  const fluxDetrended = new Float64Array(nFrames);
  const med17 = medianFilter(flux, 17);
  for (let i = 0; i < nFrames; i++) fluxDetrended[i] = flux[i] - med17[i];

  const med11 = medianFilter(fluxDetrended, 11);
  const deviations = new Float64Array(nFrames);
  for (let i = 0; i < nFrames; i++) deviations[i] = Math.abs(fluxDetrended[i] - med11[i]);
  const localMad = medianFilter(deviations, 31);
  const thresh = new Float64Array(nFrames);
  for (let i = 0; i < nFrames; i++) {
    const noiseFloor = localMad[i] * 1.4826 * 4;
    thresh[i] = med11[i] + Math.max(offset, noiseFloor);
  }

  const peakIdxs: number[] = [];
  for (let i = 1; i < nFrames - 1; i++) {
    if (!(fluxDetrended[i] > fluxDetrended[i - 1] && fluxDetrended[i] >= fluxDetrended[i + 1])) {
      continue;
    }
    // 5-point local max
    let isMax = true;
    for (let k = Math.max(0, i - 2); k <= Math.min(nFrames - 1, i + 2); k++) {
      if (fluxDetrended[k] > fluxDetrended[i]) {
        isMax = false;
        break;
      }
    }
    if (isMax && fluxDetrended[i] > thresh[i]) peakIdxs.push(i);
  }

  const peakTimes = peakIdxs.map(i => times[i]);
  const peakFlux = peakIdxs.map(i => fluxDetrended[i]);

  // Enforce min gap, keep higher flux on conflict (prefer stronger onset)
  const filtered: number[] = [];
  const filteredFlux: number[] = [];
  for (let k = 0; k < peakTimes.length; k++) {
    const t = peakTimes[k];
    const f = peakFlux[k];
    if (filtered.length === 0 || t - filtered[filtered.length - 1] >= minGapSec) {
      filtered.push(t);
      filteredFlux.push(f);
    } else if (f > filteredFlux[filteredFlux.length - 1]) {
      filtered[filtered.length - 1] = t;
      filteredFlux[filteredFlux.length - 1] = f;
    }
  }

  // Frame-center time plus filter/frame lag lands slightly before the attack;
  // ~N/8 + hop/2 centres the detected peak on the labelled onset.
  const timeCorrection = (N / 8 + hop / 2) / sr;
  const duration = buffer.duration;
  return filtered
    .map(t => Math.max(0, Math.min(duration, t + timeCorrection)))
    .filter(t => Number.isFinite(t))
    .sort((a, b) => a - b);
}

function applyLowpass(input: Float32Array, fc: number, Q: number, sr: number): Float32Array {
  const w0 = (2 * Math.PI * fc) / sr;
  const cosw0 = Math.cos(w0);
  const sinw0 = Math.sin(w0);
  const alpha = sinw0 / (2 * Q);
  const b0 = (1 - cosw0) / 2;
  const b1 = 1 - cosw0;
  const b2 = b0;
  const a0 = 1 + alpha;
  const a1 = -2 * cosw0;
  const a2 = 1 - alpha;
  const b0a = b0 / a0,
    b1a = b1 / a0,
    b2a = b2 / a0,
    a1a = a1 / a0,
    a2a = a2 / a0;
  const out = new Float32Array(input.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let n = 0; n < input.length; n++) {
    const x0 = input[n];
    const y0 = b0a * x0 + b1a * x1 + b2a * x2 - a1a * y1 - a2a * y2;
    out[n] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

function applyHighpass(input: Float32Array, fc: number, Q: number, sr: number): Float32Array {
  const w0 = (2 * Math.PI * fc) / sr;
  const cosw0 = Math.cos(w0);
  const sinw0 = Math.sin(w0);
  const alpha = sinw0 / (2 * Q);
  const b0 = (1 + cosw0) / 2;
  const b1 = -(1 + cosw0);
  const b2 = b0;
  const a0 = 1 + alpha;
  const a1 = -2 * cosw0;
  const a2 = 1 - alpha;
  const b0a = b0 / a0,
    b1a = b1 / a0,
    b2a = b2 / a0,
    a1a = a1 / a0,
    a2a = a2 / a0;
  const out = new Float32Array(input.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let n = 0; n < input.length; n++) {
    const x0 = input[n];
    const y0 = b0a * x0 + b1a * x1 + b2a * x2 - a1a * y1 - a2a * y2;
    out[n] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

function applyBandpass(input: Float32Array, lowFc: number, highFc: number, sr: number): Float32Array {
  const hp = applyHighpass(input, lowFc, 0.707, sr);
  return applyLowpass(hp, highFc, 0.707, sr);
}

function medianFilter(arr: Float64Array | Float32Array, kernel: number): Float64Array {
  const out = new Float64Array(arr.length);
  const half = Math.floor(kernel / 2);
  for (let i = 0; i < arr.length; i++) {
    const start = Math.max(0, i - half);
    const end = Math.min(arr.length, i + half + 1);
    const window: number[] = [];
    for (let j = start; j < end; j++) window.push(arr[j]);
    window.sort((a, b) => a - b);
    out[i] = window[Math.floor(window.length / 2)];
  }
  return out;
}
