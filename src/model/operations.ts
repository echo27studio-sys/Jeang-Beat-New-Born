import {
  AudioClip,
  Channel,
  Clip,
  EffectSlot,
  EffectType,
  EFFECT_DEFINITIONS,
  Instrument,
  MIXER_INSERTS,
  Mixer,
  Note,
  Pattern,
  Project,
  TICKS_PER_BEAT,
  defaultInstrumentPitch,
  patternLengthTicks,
} from './types';
import { parseJbeatString, serializeJbeatWithSamples } from './jbeatCodec';

let noteCounter = 1;
export function createNoteId(): string {
  return `n_${Date.now().toString(36)}_${(noteCounter++).toString(36)}`;
}

export function quantizeTick(tick: number, grid: number): number {
  if (grid <= 1) return Math.max(0, Math.round(tick));
  return Math.max(0, Math.floor((tick + grid / 2) / grid) * grid);
}

export function floorTick(tick: number, grid: number): number {
  if (grid <= 1) return Math.max(0, Math.floor(tick));
  return Math.max(0, Math.floor(tick / grid) * grid);
}

export function computePatternSwingOffsetTicks(
  noteStartTick: number,
  patternStepTicks: number,
  swing: number
): number {
  if (
    !Number.isFinite(noteStartTick) ||
    !Number.isFinite(patternStepTicks) ||
    patternStepTicks <= 0
  ) {
    return 0;
  }
  const stepIndex = Math.round(noteStartTick / patternStepTicks);
  if (Math.abs(noteStartTick - stepIndex * patternStepTicks) > 0.5 || stepIndex % 2 === 0) {
    return 0;
  }
  const safeSwing = Number.isFinite(swing) ? Math.max(0, Math.min(0.75, swing)) : 0;
  return safeSwing * patternStepTicks * 0.5;
}

/**
 * Bjorklund Euclidean rhythm generator: evenly distributes `hits` across `steps`.
 */
export function euclidPattern(hits: number, steps: number, rotation = 0): boolean[] {
  const n = Math.max(1, Math.min(64, Math.floor(steps)));
  const k = Math.max(0, Math.min(n, Math.floor(hits)));
  if (k === 0) return Array(n).fill(false);
  if (k === n) return Array(n).fill(true);

  const result: boolean[] = [];
  for (let i = 0; i < n; i++) {
    result.push(Math.floor(((i * k) % n)) < k);
  }
  // Standard Bjorklund onset ordering (onset at index 0)
  const bjork: boolean[] = Array(n).fill(false);
  let bucket = 0;
  for (let i = 0; i < n; i++) {
    bucket += k;
    if (bucket >= n) {
      bucket -= n;
      bjork[i] = true;
    }
  }
  // Shift so step 0 is always a downbeat hit when rotation === 0
  const firstHit = bjork.indexOf(true);
  const base =
    firstHit > 0 ? [...bjork.slice(firstHit), ...bjork.slice(0, firstHit)] : bjork;

  const rot = ((rotation % n) + n) % n;
  if (rot === 0) return base;
  return [...base.slice(n - rot), ...base.slice(0, n - rot)];
}

export function getActivePattern(project: Project): Pattern {
  return (
    project.patterns.find((p) => p.id === project.currentPatternId) ??
    project.patterns[0]
  );
}

export function toggleChannelStep(
  project: Project,
  channelId: number,
  stepIndex: number
): Project {
  const pattern = getActivePattern(project);
  const channel = project.channels.find((c) => c.id === channelId);
  if (!pattern || !channel) return project;

  const targetTick = stepIndex * pattern.stepTicks;
  const existing = pattern.notes[channelId] ?? [];
  const hasAtStep = existing.some(
    (n) => Math.abs(n.startTick - targetTick) < pattern.stepTicks / 2
  );

  const nextNotes = hasAtStep
    ? existing.filter(
        (n) => Math.abs(n.startTick - targetTick) >= pattern.stepTicks / 2
      )
    : [
        ...existing,
        {
          id: createNoteId(),
          startTick: targetTick,
          durationTicks: pattern.stepTicks,
          pitch: defaultInstrumentPitch(channel.instrument),
          velocity: 100,
          pan: 0,
          finePitch: 0,
        },
      ].sort((a, b) => a.startTick - b.startTick);

  return updatePatternNotes(project, pattern.id, channelId, nextNotes);
}

export function updatePatternNotes(
  project: Project,
  patternId: number,
  channelId: number,
  notes: Note[]
): Project {
  return {
    ...project,
    patterns: project.patterns.map((p) =>
      p.id === patternId
        ? {
            ...p,
            notes: {
              ...p.notes,
              [channelId]: [...notes].sort((a, b) => a.startTick - b.startTick),
            },
          }
        : p
    ),
  };
}

export function applyEuclideanToChannel(
  project: Project,
  channelId: number,
  hits: number,
  rotation = 0
): Project {
  const pattern = getActivePattern(project);
  const channel = project.channels.find((c) => c.id === channelId);
  if (!pattern || !channel) return project;

  const mask = euclidPattern(hits, pattern.lengthSteps, rotation);
  const pitch = defaultInstrumentPitch(channel.instrument);
  const nextNotes: Note[] = [];
  mask.forEach((on, step) => {
    if (on) {
      nextNotes.push({
        id: createNoteId(),
        startTick: step * pattern.stepTicks,
        durationTicks: pattern.stepTicks,
        pitch,
        velocity: step % 4 === 0 ? 110 : 92,
        pan: 0,
        finePitch: 0,
      });
    }
  });
  return updatePatternNotes(project, pattern.id, channelId, nextNotes);
}

export function rotateChannelSteps(
  project: Project,
  channelId: number,
  deltaSteps: number
): Project {
  const pattern = getActivePattern(project);
  if (!pattern) return project;
  const totalTicks = patternLengthTicks(pattern);
  const shiftTicks = deltaSteps * pattern.stepTicks;
  const notes = pattern.notes[channelId] ?? [];
  const rotated = notes.map((n) => ({
    ...n,
    startTick: (((n.startTick + shiftTicks) % totalTicks) + totalTicks) % totalTicks,
  }));
  return updatePatternNotes(project, pattern.id, channelId, rotated);
}

export function fillChannelEveryNSteps(
  project: Project,
  channelId: number,
  every: number
): Project {
  const pattern = getActivePattern(project);
  const channel = project.channels.find((c) => c.id === channelId);
  if (!pattern || !channel) return project;
  const pitch = defaultInstrumentPitch(channel.instrument);
  const next: Note[] = [];
  for (let s = 0; s < pattern.lengthSteps; s += every) {
    next.push({
      id: createNoteId(),
      startTick: s * pattern.stepTicks,
      durationTicks: pattern.stepTicks,
      pitch,
      velocity: s % 4 === 0 ? 105 : 84,
      pan: 0,
      finePitch: 0,
    });
  }
  return updatePatternNotes(project, pattern.id, channelId, next);
}

/**
 * Adds musical hip-hop groove velocity variation (accents on downbeats, lighter ghost hits).
 */
export function humanizeChannelNotes(
  project: Project,
  channelId: number,
  amount = 0.22
): Project {
  const pattern = getActivePattern(project);
  if (!pattern) return project;
  const existing = pattern.notes[channelId] ?? [];
  if (existing.length === 0) return project;

  const humanized = existing.map((n, idx) => {
    const isDownbeat = n.startTick % (pattern.stepTicks * 4) === 0;
    const isOffbeat = Math.floor(n.startTick / pattern.stepTicks) % 2 === 1;
    const jitter = (Math.sin(idx * 12.9898 + n.startTick * 0.37) * 43758.5453) % 1;
    const signed = jitter * 2 - 1; // deterministic -1..1
    const base = isDownbeat ? 108 : isOffbeat ? 82 : 96;
    const vel = Math.round(
      Math.max(36, Math.min(126, n.velocity * (1 - amount) + base * amount + signed * 14 * amount))
    );
    return { ...n, velocity: vel };
  });

  return updatePatternNotes(project, pattern.id, channelId, humanized);
}

/**
 * FL Studio Alt+U style note chopper for instant trap hi-hat rolls (2x, 3x triplet, 4x stutter)
 * with subtle ascending velocity crescendo.
 */
export function chopNotes(
  notes: Note[],
  targetIds: string[],
  divisions: 2 | 3 | 4,
  rampVelocity = true
): Note[] {
  const ids = targetIds.length > 0 ? new Set(targetIds) : new Set(notes.map((n) => n.id));
  const out: Note[] = [];
  for (const n of notes) {
    if (!ids.has(n.id) || n.durationTicks < divisions * 4) {
      out.push(n);
      continue;
    }
    const sliceDur = Math.max(4, Math.floor(n.durationTicks / divisions));
    for (let i = 0; i < divisions; i++) {
      const start = n.startTick + Math.round((i * n.durationTicks) / divisions);
      const frac = divisions > 1 ? i / (divisions - 1) : 1;
      const vel = rampVelocity
        ? Math.max(45, Math.min(127, Math.round(n.velocity * (0.68 + 0.38 * frac))))
        : n.velocity;
      out.push({
        ...n,
        id: i === 0 ? n.id : createNoteId(),
        startTick: start,
        durationTicks: sliceDur,
        velocity: vel,
      });
    }
  }
  return out;
}

export function findFreeMixerInsert(project: Project): number {
  const used = new Set(project.channels.map((c) => c.mixerTrack));
  // Reserve 7 (Reverb) and 8 (Delay) if possible
  for (let i = 1; i <= 24; i++) {
    if (i === 7 || i === 8) continue;
    if (!used.has(i)) return i;
  }
  for (let i = 1; i <= 24; i++) {
    if (!used.has(i)) return i;
  }
  return 1;
}

export function addChannelToProject(
  project: Project,
  name: string,
  instrument: Instrument,
  mixerTrack?: number,
  colorIndex?: number
): { project: Project; channel: Channel } {
  const id = project.nextId;
  const targetInsert = mixerTrack ?? findFreeMixerInsert(project);
  const color = colorIndex ?? project.channels.length % 8;
  const channel: Channel = {
    id,
    name,
    instrument,
    volume: 0.78,
    pan: 0,
    muted: false,
    solo: false,
    color,
    mixerTrack: targetInsert,
  };

  const mixerTracks = project.mixer.tracks.map((t) =>
    t.index === targetInsert && t.name.startsWith('Insert ')
      ? { ...t, name, color }
      : t
  );

  return {
    channel,
    project: {
      ...project,
      nextId: project.nextId + 1,
      channels: [...project.channels, channel],
      mixer: { ...project.mixer, tracks: mixerTracks },
    },
  };
}

export function splitPatternByChannel(project: Project, patternId: number): Project {
  const src = project.patterns.find((p) => p.id === patternId);
  if (!src) return project;

  const activeChannelIds = Object.keys(src.notes)
    .map(Number)
    .filter((cid) => (src.notes[cid]?.length ?? 0) > 0);

  if (activeChannelIds.length <= 1) return project;

  let nextId = project.nextId;
  const newPatterns: Pattern[] = [];
  for (const cid of activeChannelIds) {
    const ch = project.channels.find((c) => c.id === cid);
    newPatterns.push({
      id: nextId++,
      name: `${src.name} - ${ch?.name ?? `Ch ${cid}`}`,
      color: ch?.color ?? src.color,
      lengthSteps: src.lengthSteps,
      stepTicks: src.stepTicks,
      notes: { [cid]: src.notes[cid].map((n) => ({ ...n, id: createNoteId() })) },
    });
  }

  return {
    ...project,
    nextId,
    patterns: [...project.patterns, ...newPatterns],
    currentPatternId: newPatterns[0].id,
  };
}

export function makeClipUnique(project: Project, clipId: number): Project {
  const clip = project.song.clips.find((c) => c.id === clipId);
  if (!clip || clip.type !== 'pattern') return project;
  const src = project.patterns.find((p) => p.id === clip.patternId);
  if (!src) return project;

  const newPatId = project.nextId;
  const clonedNotes: Record<number, Note[]> = {};
  for (const [k, list] of Object.entries(src.notes)) {
    clonedNotes[Number(k)] = list.map((n) => ({ ...n, id: createNoteId() }));
  }

  const newPattern: Pattern = {
    ...src,
    id: newPatId,
    name: `${src.name} #2`,
    notes: clonedNotes,
  };

  return {
    ...project,
    nextId: project.nextId + 1,
    patterns: [...project.patterns, newPattern],
    song: {
      ...project.song,
      clips: project.song.clips.map((c) =>
        c.id === clipId && c.type === 'pattern'
          ? { ...c, patternId: newPatId }
          : c
      ),
    },
  };
}

/**
 * Checks whether adding a send from `fromTrack` -> `toTrack` creates a feedback loop.
 */
export function wouldCreateSendLoop(
  mixer: Mixer,
  fromTrack: number,
  toTrack: number
): boolean {
  if (fromTrack === toTrack || toTrack === 0 || fromTrack === 0) return true;
  const visited = new Set<number>();
  const stack = [toTrack];
  while (stack.length > 0) {
    const curr = stack.pop()!;
    if (curr === fromTrack) return true;
    if (visited.has(curr)) continue;
    visited.add(curr);
    const track = mixer.tracks.find((t) => t.index === curr);
    if (track) {
      for (const s of track.sends) {
        if (s.level > 0) stack.push(s.target);
      }
    }
  }
  return false;
}

export function createEffectSlot(id: number, type: EffectType): EffectSlot {
  const def = EFFECT_DEFINITIONS[type];
  return {
    id,
    type,
    enabled: true,
    mix: def.defaultMix,
    params: def.params.map((p) => p.default),
  };
}

export const CHORD_STAMPS: { id: string; label: string; intervals: number[] }[] = [
  { id: 'SINGLE', label: 'Single Note', intervals: [0] },
  { id: 'MIN', label: 'Minor Triad', intervals: [0, 3, 7] },
  { id: 'MAJ', label: 'Major Triad', intervals: [0, 4, 7] },
  { id: 'MIN7', label: 'Minor 7th', intervals: [0, 3, 7, 10] },
  { id: 'MAJ7', label: 'Major 7th', intervals: [0, 4, 7, 11] },
  { id: 'SUS2', label: 'Sus2', intervals: [0, 2, 7] },
  { id: 'SUS4', label: 'Sus4', intervals: [0, 5, 7] },
  { id: 'OCT', label: 'Octave', intervals: [0, 12] },
];

export function serializeJbeat(project: Project): string {
  return serializeJbeatWithSamples(project);
}

export function parseJbeat(raw: string): Project {
  return parseJbeatString(raw).project;
}

/**
 * Resolves the target Mixer insert index for a Playlist AudioClip:
 * per-clip `mixerTrack` override -> parent PlaylistTrack `mixerTrack` -> Master (0).
 */
export function resolveAudioClipMixerTrack(project: Project, clip: AudioClip): number {
  if (
    typeof clip.mixerTrack === 'number' &&
    Number.isFinite(clip.mixerTrack) &&
    clip.mixerTrack >= 0 &&
    clip.mixerTrack <= MIXER_INSERTS
  ) {
    return Math.round(clip.mixerTrack);
  }
  const track = project.song.tracks.find((t) => t.id === clip.trackId);
  if (
    track &&
    typeof track.mixerTrack === 'number' &&
    Number.isFinite(track.mixerTrack) &&
    track.mixerTrack >= 0 &&
    track.mixerTrack <= MIXER_INSERTS
  ) {
    return Math.round(track.mixerTrack);
  }
  return 0;
}

export interface AudioClipPlaybackWindow {
  offsetSec: number;
  playDurationSec: number;
  startDelaySec: number;
}

export interface AudioClipEnvelopePoint {
  elapsedSec: number;
  value: number;
}

export function audioClipEnvelopeValue(
  clip: AudioClip,
  elapsedSec: number,
  totalDurationSec: number
): number {
  if (!Number.isFinite(totalDurationSec) || totalDurationSec <= 0) return 1;
  const total = totalDurationSec;
  const elapsed = Math.max(0, Math.min(total, Number.isFinite(elapsedSec) ? elapsedSec : 0));
  const fadeIn = Number.isFinite(clip.fadeInSec)
    ? Math.max(0, Math.min(total, clip.fadeInSec ?? 0))
    : 0;
  const fadeOut = Number.isFinite(clip.fadeOutSec)
    ? Math.max(0, Math.min(total, clip.fadeOutSec ?? 0))
    : 0;
  const inValue = fadeIn > 0 ? Math.min(1, elapsed / fadeIn) : 1;
  const outValue = fadeOut > 0 ? Math.min(1, (total - elapsed) / fadeOut) : 1;
  return Math.max(0, Math.min(1, inValue, outValue));
}

export function computeAudioClipEnvelopePoints(
  clip: AudioClip,
  fromElapsedSec: number,
  segmentDurationSec: number,
  totalDurationSec: number
): AudioClipEnvelopePoint[] {
  if (!Number.isFinite(totalDurationSec) || totalDurationSec <= 0) {
    return [{ elapsedSec: 0, value: 1 }];
  }
  const total = totalDurationSec;
  const start = Math.max(0, Math.min(total, Number.isFinite(fromElapsedSec) ? fromElapsedSec : 0));
  const safeSegmentDuration = Number.isFinite(segmentDurationSec)
    ? Math.max(0, segmentDurationSec)
    : 0;
  const end = Math.max(start, Math.min(total, start + safeSegmentDuration));
  const fadeIn = Number.isFinite(clip.fadeInSec)
    ? Math.max(0, Math.min(total, clip.fadeInSec ?? 0))
    : 0;
  const fadeOut = Number.isFinite(clip.fadeOutSec)
    ? Math.max(0, Math.min(total, clip.fadeOutSec ?? 0))
    : 0;
  if (fadeIn === 0 && fadeOut === 0) {
    return [{ elapsedSec: start, value: 1 }];
  }
  const times = new Set<number>([start, end]);
  for (const point of [fadeIn, total - fadeOut]) {
    if (point > start && point < end) times.add(point);
  }
  if (fadeIn > 0 && fadeOut > 0 && fadeIn + fadeOut > total) {
    const crossover = (total * fadeIn) / (fadeIn + fadeOut);
    if (crossover > start && crossover < end) times.add(crossover);
  }
  return Array.from(times)
    .sort((a, b) => a - b)
    .map((elapsedSec) => ({ elapsedSec, value: audioClipEnvelopeValue(clip, elapsedSec, total) }));
}

/**
 * Shared playback-window calculation for Playlist AudioClips used identically by
 * live clip triggering, mid-clip seek/resume, and offline WAV loop rendering.
 */
export function computeAudioClipWindow(
  clip: AudioClip,
  fromTick: number,
  tempo: number,
  bufferDurationSec: number
): AudioClipPlaybackWindow | null {
  if (!Number.isFinite(bufferDurationSec) || bufferDurationSec <= 0) return null;
  const safeTempo = Number.isFinite(tempo) && tempo > 0 ? tempo : 140;
  const secPerTick = 60 / safeTempo / TICKS_PER_BEAT;
  const clipEnd = clip.startTick + clip.lengthTicks;
  if (fromTick >= clipEnd) return null;

  const baseOffset =
    typeof clip.sourceOffsetSec === 'number' && Number.isFinite(clip.sourceOffsetSec)
      ? Math.max(0, clip.sourceOffsetSec)
      : 0;

  let offsetSec = baseOffset;
  let remainingClipSec = clip.lengthTicks * secPerTick;
  let startDelaySec = 0;

  if (fromTick > clip.startTick) {
    offsetSec = baseOffset + (fromTick - clip.startTick) * secPerTick;
    remainingClipSec = (clipEnd - fromTick) * secPerTick;
  } else {
    startDelaySec = (clip.startTick - fromTick) * secPerTick;
  }

  if (offsetSec >= bufferDurationSec) return null;
  const playDurationSec = Math.min(bufferDurationSec - offsetSec, remainingClipSec);
  if (playDurationSec <= 0.005) return null;

  return { offsetSec, playDurationSec, startDelaySec };
}

/**
 * Splits a Playlist clip at `relTicks` from `clip.startTick`, preserving exact
 * audio source offsets so the right-hand audio slice starts at the exact cut sample position.
 */
export function sliceClipAtTick(
  clip: Clip,
  relTicks: number,
  tempo: number,
  rightId: number,
  sampleDurationSec?: number
): [Clip, Clip] | null {
  if (!Number.isFinite(relTicks) || relTicks <= 0 || relTicks >= clip.lengthTicks) {
    return null;
  }

  if (clip.type === 'audio') {
    const safeTempo = Number.isFinite(tempo) && tempo > 0 ? tempo : 140;
    const secPerTick = 60 / safeTempo / TICKS_PER_BEAT;
    const baseOffset =
      typeof clip.sourceOffsetSec === 'number' && Number.isFinite(clip.sourceOffsetSec)
        ? Math.max(0, clip.sourceOffsetSec)
        : 0;
    const cutOffsetSec = baseOffset + relTicks * secPerTick;
    const rightOffsetSec =
      sampleDurationSec !== undefined && Number.isFinite(sampleDurationSec)
        ? Math.min(Math.max(0, sampleDurationSec), cutOffsetSec)
        : cutOffsetSec;

    const left: AudioClip = {
      ...clip,
      lengthTicks: relTicks,
      fadeOutSec: undefined,
    };
    const right: AudioClip = {
      ...clip,
      id: rightId,
      startTick: clip.startTick + relTicks,
      lengthTicks: clip.lengthTicks - relTicks,
      sourceOffsetSec: Number(rightOffsetSec.toFixed(6)),
      fadeInSec: undefined,
    };
    return [left, right];
  }

  if (clip.type === 'automation') {
    const leftPoints = clip.points.filter((pt) => pt.tick <= relTicks);
    const rightPoints = clip.points
      .filter((pt) => pt.tick >= relTicks)
      .map((pt) => ({ ...pt, tick: pt.tick - relTicks }));
    const left: Clip = {
      ...clip,
      lengthTicks: relTicks,
      points: leftPoints.length > 0 ? leftPoints : [{ tick: 0, value: clip.points[0]?.value ?? 0.8 }],
    };
    const right: Clip = {
      ...clip,
      id: rightId,
      startTick: clip.startTick + relTicks,
      lengthTicks: clip.lengthTicks - relTicks,
      points:
        rightPoints.length > 0
          ? rightPoints
          : [{ tick: 0, value: clip.points[clip.points.length - 1]?.value ?? 0.8 }],
    };
    return [left, right];
  }

  const left: Clip = { ...clip, lengthTicks: relTicks };
  const right: Clip = {
    ...clip,
    id: rightId,
    startTick: clip.startTick + relTicks,
    lengthTicks: clip.lengthTicks - relTicks,
  };
  return [left, right];
}

/**
 * Extracts the slice of waveform peak buckets visible for an AudioClip's
 * current `sourceOffsetSec` and `lengthTicks` so sliced/trimmed clips show accurate audio peaks.
 */
export function sliceAudioPeaksForClip(
  peaks: number[],
  clip: AudioClip,
  tempo: number,
  sampleDurationSec: number
): number[] {
  if (!peaks || peaks.length === 0) return [];
  if (!Number.isFinite(sampleDurationSec) || sampleDurationSec <= 0) return peaks;
  const safeTempo = Number.isFinite(tempo) && tempo > 0 ? tempo : 140;
  const secPerTick = 60 / safeTempo / TICKS_PER_BEAT;
  const baseOffset =
    typeof clip.sourceOffsetSec === 'number' && Number.isFinite(clip.sourceOffsetSec)
      ? Math.max(0, clip.sourceOffsetSec)
      : 0;
  const clipDurSec = Math.max(0.01, clip.lengthTicks * secPerTick);

  const startFrac = Math.max(0, Math.min(1, baseOffset / sampleDurationSec));
  const endFrac = Math.max(startFrac, Math.min(1, (baseOffset + clipDurSec) / sampleDurationSec));

  if (startFrac >= 0.999) return [0.04];

  const startIdx = Math.min(peaks.length - 1, Math.floor(startFrac * peaks.length));
  const endIdx = Math.max(startIdx + 1, Math.min(peaks.length, Math.ceil(endFrac * peaks.length)));
  return peaks.slice(startIdx, endIdx);
}
