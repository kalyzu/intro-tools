// Pattern matching for drum beats – finds repeating interval from user markers and extends it
// Pure TS, no deps, O(n log n)

export interface Pattern {
  interval: number; // average interval, for consumers that need a single estimate
  intervals: number[]; // repeating interval sequence in seconds, aligned to the first marker
  nextIntervalIndex: number; // next position in intervals after the seed markers
  phase: number; // first marker time
  confidence: number; // 0-1
  tolerance: number; // absolute seconds
}

export interface PatternOptions {
  toleranceSec?: number; // absolute, default 0.06 (60ms) – matches onset minGap and 50ms eval tol
  toleranceRel?: number; // relative, default 0.08 (8%)
  minRepeats?: number; // minimal occurrences to be considered pattern, default 2
}

/**
 * Infer a repeating interval sequence from sorted marker times. Repeated
 * sequences are averaged by position; otherwise all observed intervals form
 * the seed sequence, allowing uneven rhythms to be continued.
 */
export function findRepeatingPattern(
  times: number[],
  _duration: number,
  options: PatternOptions = {}
): Pattern | null {
  const tolAbs = options.toleranceSec ?? 0.06;
  const tolRel = options.toleranceRel ?? 0.08;
  const minRepeats = Math.max(1, Math.floor(options.minRepeats ?? 2));

  const sorted = times
    .filter(t => Number.isFinite(t))
    .sort((a, b) => a - b);
  if (sorted.length < 2) return null;

  const iois: number[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const d = sorted[i + 1] - sorted[i];
    if (d > 1e-6) iois.push(d);
  }
  if (iois.length === 0) return null;

  // Find the shortest interval period whose by-position repeats agree.
  // interval 0 is always the gap from the first seed marker to the second,
  // so `intervals` stays phase-aligned with `phase`.
  let intervals: number[] = iois.slice();
  let cycles = 1;
  const maxPeriod = Math.floor(iois.length / Math.max(2, minRepeats));
  for (let period = 1; period <= maxPeriod; period++) {
    const groups = Array.from({ length: period }, () => [] as number[]);
    for (let i = 0; i < iois.length; i++) groups[i % period].push(iois[i]);
    const repeats = Math.min(...groups.map(group => group.length));
    if (repeats < minRepeats) continue;

    const means: number[] = [];
    const matches = groups.every(group => {
      const mean = group.reduce((sum, value) => sum + value, 0) / group.length;
      const tolerance = Math.max(tolAbs, mean * tolRel);
      if (!group.every(value => Math.abs(value - mean) <= tolerance)) return false;
      means.push(mean);
      return true;
    });
    if (matches) {
      intervals = means;
      cycles = repeats;
      break;
    }
  }

  const interval = intervals.reduce((sum, value) => sum + value, 0) / intervals.length;
  if (!Number.isFinite(interval) || interval <= 0) return null;
  const tolerance = Math.max(tolAbs, interval * tolRel);
  const confidence = cycles > 1 ? Math.min(1, 0.5 + cycles * 0.1) : 0.3;
  return {
    interval,
    intervals,
    nextIntervalIndex: iois.length % intervals.length,
    phase: sorted[0],
    confidence,
    tolerance,
  };
}

/**
 * Repeat the seed's interval sequence after its last marker and before its first.
 */
export function extendPattern(
  seedTimes: number[],
  pattern: Pattern,
  duration: number,
  existingTimes: number[] = []
): number[] {
  const sortedSeed = [...seedTimes].sort((a, b) => a - b);
  const allExisting = [...existingTimes, ...sortedSeed].sort((a, b) => a - b);
  const result: number[] = [];

  const seq = pattern.intervals.filter(v => Number.isFinite(v) && v > 0);
  if (sortedSeed.length < 2 || seq.length === 0) return result;

  const isExisting = (time: number) => allExisting.some(existing => Math.abs(existing - time) < 0.03);
  const first = sortedSeed[0];
  const last = sortedSeed[sortedSeed.length - 1];

  let time = last;
  let index = ((pattern.nextIntervalIndex % seq.length) + seq.length) % seq.length;
  while (time < duration) {
    time += seq[index];
    index = (index + 1) % seq.length;
    if (!Number.isFinite(time)) break;
    if (time <= duration && !isExisting(time)) result.push(time);
  }

  time = first;
  index = seq.length - 1;
  while (time > 0) {
    time -= seq[index];
    index = (index - 1 + seq.length) % seq.length;
    if (!Number.isFinite(time)) break;
    if (time >= 0 && !isExisting(time)) result.push(time);
  }

  return result.sort((a, b) => a - b);
}

/**
 * Smart combine: use the full interval sequence to filter/snap raw detections
 * to the pattern grid and fill any missing grid positions between them.
 */
export function quantizeToPattern(
  rawTimes: number[],
  pattern: Pattern,
  duration: number
): { filtered: number[]; filled: number[] } {
  const raw = rawTimes.filter(t => Number.isFinite(t)).sort((a, b) => a - b);
  const seq = pattern.intervals.filter(v => Number.isFinite(v) && v > 0);
  if (raw.length === 0 || seq.length === 0) return { filtered: [], filled: [] };

  const tol = pattern.tolerance;
  const gridTimes: number[] = [];
  const pushGrid = (t: number) => {
    if (t >= 0 && t <= duration) gridTimes.push(t);
  };

  // Forward and backward from the phase, using the actual repeating sequence
  // (not just pattern.interval, which would destroy uneven rhythms).
  pushGrid(pattern.phase);
  let time = pattern.phase;
  let index = 0;
  while (time <= duration) {
    time += seq[index];
    index = (index + 1) % seq.length;
    if (!Number.isFinite(time)) break;
    pushGrid(time);
  }

  time = pattern.phase;
  index = seq.length - 1;
  while (time >= 0) {
    time -= seq[index];
    index = (index - 1 + seq.length) % seq.length;
    if (!Number.isFinite(time)) break;
    pushGrid(time);
  }

  gridTimes.sort((a, b) => a - b);
  const uniqueGrid = gridTimes.filter((t, i) => i === 0 || t - gridTimes[i - 1] > 1e-6);

  // Map each grid point to the closest raw detection within tolerance.
  const bestRawForGrid = new Map<number, number>(); // grid index -> distance
  for (const r of raw) {
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < uniqueGrid.length; i++) {
      const d = Math.abs(r - uniqueGrid[i]);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0 && bestDist <= tol) {
      const prev = bestRawForGrid.get(bestIdx);
      if (prev === undefined || bestDist < prev) bestRawForGrid.set(bestIdx, bestDist);
    }
  }

  const filtered = [...bestRawForGrid.keys()]
    .map(i => uniqueGrid[i])
    .sort((a, b) => a - b);

  const filled: number[] = [];
  const minRaw = raw[0];
  const maxRaw = raw[raw.length - 1];
  for (let i = 0; i < uniqueGrid.length; i++) {
    if (bestRawForGrid.has(i)) continue;
    const gt = uniqueGrid[i];
    if (gt > minRaw && gt < maxRaw) filled.push(gt);
  }

  return { filtered, filled: filled.sort((a, b) => a - b) };
}
