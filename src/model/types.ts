/**
 * Core Jeang-Beat 3.0 data model — faithfully adapted from echo27studio-sys/Jeang-Beat
 * (core/model: Project, Instrument, Mixer, Song, Timing, Scale).
 */

export const TICKS_PER_BEAT = 96;
export const TICKS_PER_STEP = 24;
export const TICKS_PER_BAR = 384;
export const MIN_TEMPO = 10;
export const MAX_TEMPO = 999;

export function clampTempo(bpm: number): number {
  if (!Number.isFinite(bpm)) return 140;
  const clamped = Math.max(MIN_TEMPO, Math.min(MAX_TEMPO, bpm));
  return Math.round(clamped * 100) / 100;
}

export function formatTempo(bpm: number): string {
  const safe = clampTempo(bpm);
  return Number.isInteger(safe) ? String(safe) : String(safe);
}
export const ROOT_PITCH = 60; // C4
export const MIXER_INSERTS = 24;
export const EFFECT_SLOTS = 10;
export const FADER_UNITY = 0.8;
export const CURRENT_FORMAT_VERSION = 3;

export const JB_COLORS = {
  background: '#0F1115',
  surface: '#181B22',
  surfaceRaised: '#222632',
  outline: '#2E3342',
  gridLine: '#262A36',
  gridBeat: '#353B4C',
  stepOff: '#2A2F3C',
  stepOffAccent: '#333A4A',
  text: '#E8EAF0',
  textDim: '#9AA1B2',
  accent: '#F2B33D',
  record: '#E5484D',
  playhead: '#FFFFFF',
  channels: [
    '#F2B33D', // 0: gold
    '#E5484D', // 1: red
    '#FF8A3D', // 2: orange
    '#3DD6C6', // 3: teal
    '#5B8CFF', // 4: blue
    '#B57BFF', // 5: purple
    '#4CD964', // 6: green
    '#FF6FB1', // 7: pink
  ],
} as const;

export function channelColor(index: number): string {
  const len = JB_COLORS.channels.length;
  return JB_COLORS.channels[((index % len) + len) % len];
}

export type DrumSound =
  | 'KICK'
  | 'SNARE'
  | 'CLAP'
  | 'HAT_CLOSED'
  | 'HAT_OPEN'
  | 'RIM'
  | 'TOM'
  | 'CRASH'
  | 'PERC'
  | 'SHAKER'
  | 'CHHING'
  | 'SKOR';

export const DRUM_SOUNDS: {
  id: DrumSound;
  label: string;
  defaultChoke: number;
  isKhmer?: boolean;
}[] = [
  { id: 'KICK', label: 'Kick', defaultChoke: 0 },
  { id: 'SNARE', label: 'Snare', defaultChoke: 0 },
  { id: 'CLAP', label: 'Clap', defaultChoke: 0 },
  { id: 'HAT_CLOSED', label: 'Closed Hat', defaultChoke: 1 },
  { id: 'HAT_OPEN', label: 'Open Hat', defaultChoke: 1 },
  { id: 'RIM', label: 'Rimshot', defaultChoke: 0 },
  { id: 'TOM', label: 'Tom', defaultChoke: 0 },
  { id: 'CRASH', label: 'Crash', defaultChoke: 0 },
  { id: 'PERC', label: 'Perc', defaultChoke: 0 },
  { id: 'SHAKER', label: 'Shaker', defaultChoke: 0 },
  { id: 'CHHING', label: 'Chhing (Khmer)', defaultChoke: 2, isKhmer: true },
  { id: 'SKOR', label: 'Skor (Khmer)', defaultChoke: 0, isKhmer: true },
];

export type Waveform = 'SAW' | 'SQUARE' | 'TRIANGLE' | 'SINE';

export const SWING_PRESETS = [0, 0.53, 0.57, 0.6] as const;

export type Instrument =
  | {
      type: 'drum';
      sound: DrumSound;
      tune: number; // -24..24 semitones
      decay: number; // 0.05..1
      chokeGroup: number;
    }
  | {
      type: 'bass808';
      decay: number; // 0.1..4s
      glide: number; // 0..0.5s
      drive: number; // 0..1
      punch: number; // 0..1
      tune: number; // -12..12 semitones
    }
  | {
      type: 'synth';
      waveform: Waveform;
      cutoff: number; // 0..1
      resonance: number; // 0..1
      attack: number; // 0.002..1s
      decay: number; // 0.05..2s
      sustain: number; // 0..1
      release: number; // 0.02..2s
      detune: number; // 0..50 cents
      envAmount: number; // 0..1
    }
  | {
      type: 'sampler';
      sampleId: string;
      rootPitch: number;
      tune: number; // -24..24
      decay: number; // 0.05..1
    };

export function isMelodicInstrument(inst: Instrument): boolean {
  return inst.type === 'bass808' || inst.type === 'synth';
}

export function defaultInstrumentPitch(inst: Instrument): number {
  switch (inst.type) {
    case 'drum':
      return ROOT_PITCH;
    case 'sampler':
      return inst.rootPitch;
    case 'bass808':
      return 36; // C2
    case 'synth':
      return 60; // C4
  }
}

export interface Channel {
  id: number;
  name: string;
  instrument: Instrument;
  volume: number; // 0..1
  pan: number; // -1..1
  muted: boolean;
  solo: boolean;
  color: number; // index into JB_COLORS.channels
  mixerTrack: number; // 0 = Master, 1..24 = Insert
  swing?: number; // 0..0.75; undefined inherits Project.swing
}

export interface Note {
  id: string;
  startTick: number;
  durationTicks: number;
  pitch: number; // MIDI 0..127
  velocity: number; // 1..127
  pan: number; // -1..1
  finePitch: number; // -100..100 cents
  slide?: boolean; // FL-style slide note (glides overlapping/target pitch)
}

export interface Pattern {
  id: number;
  name: string;
  color: number;
  lengthSteps: number; // 16, 32, 48, 64...
  stepTicks: number; // 24 for 4/4, 32 for 12/8
  notes: Record<number, Note[]>; // keyed by channelId
}

export interface PatternVariationPair {
  a: number | null;
  b: number | null;
}

export function patternLengthTicks(pattern: Pattern): number {
  return Math.max(TICKS_PER_BAR, pattern.lengthSteps * pattern.stepTicks);
}

export interface PlaylistTrack {
  id: number;
  name: string;
  muted: boolean;
  solo: boolean;
  color: number;
  /** Optional default Mixer insert index (0 = Master, 1..24 = Insert) for audio clips on this track. */
  mixerTrack?: number;
}

export interface AutoPoint {
  tick: number; // relative to clip start
  value: number; // 0..1
}

export type AutomationTarget =
  | { type: 'mixer_volume'; track: number }
  | { type: 'mixer_pan'; track: number }
  | { type: 'channel_volume'; channelId: number }
  | { type: 'effect_mix'; track: number; slotId: number }
  | { type: 'filter_cutoff'; track: number; slotId: number };

export interface AudioClip {
  type: 'audio';
  id: number;
  trackId: number;
  startTick: number;
  lengthTicks: number;
  sampleId: string;
  name: string;
  gain: number;
  /** Optional non-destructive fade durations, in seconds. */
  fadeInSec?: number;
  fadeOutSec?: number;
  color: number;
  muted: boolean;
  /** Optional per-clip Mixer insert override (0 = Master, 1..24 = Insert). Undefined inherits PlaylistTrack.mixerTrack ?? 0. */
  mixerTrack?: number;
  /** Optional start offset in seconds within the source sample buffer (defaults to 0). */
  sourceOffsetSec?: number;
}

export type Clip =
  | {
      type: 'pattern';
      id: number;
      trackId: number;
      startTick: number;
      lengthTicks: number;
      patternId: number;
      muted: boolean;
    }
  | AudioClip
  | {
      type: 'automation';
      id: number;
      trackId: number;
      startTick: number;
      lengthTicks: number;
      name: string;
      target: AutomationTarget;
      points: AutoPoint[];
      color: number;
      muted: boolean;
    };

export interface Song {
  tracks: PlaylistTrack[];
  clips: Clip[];
  loopStart: number; // -1 if none
  loopEnd: number;
}

export type EffectType =
  | 'EQ'
  | 'COMPRESSOR'
  | 'LIMITER'
  | 'SOFT_CLIPPER'
  | 'REVERB'
  | 'DELAY'
  | 'SATURATOR'
  | 'FILTER';

export interface EffectParamDef {
  name: string;
  min: number;
  max: number;
  default: number;
  unit: string;
  step?: number;
}

export const EFFECT_DEFINITIONS: Record<
  EffectType,
  { label: string; shortLabel: string; defaultMix: number; params: EffectParamDef[] }
> = {
  EQ: {
    label: 'Parametric EQ (3-Band)',
    shortLabel: 'EQ 3',
    defaultMix: 1,
    params: [
      { name: 'Low Freq', min: 40, max: 350, default: 100, unit: 'Hz', step: 1 },
      { name: 'Low Gain', min: -12, max: 12, default: 0, unit: 'dB', step: 0.5 },
      { name: 'Mid Freq', min: 300, max: 5000, default: 1200, unit: 'Hz', step: 10 },
      { name: 'Mid Gain', min: -12, max: 12, default: 0, unit: 'dB', step: 0.5 },
      { name: 'Mid Q', min: 0.4, max: 6, default: 1.2, unit: 'Q', step: 0.1 },
      { name: 'High Freq', min: 3000, max: 16000, default: 8000, unit: 'Hz', step: 50 },
      { name: 'High Gain', min: -12, max: 12, default: 0, unit: 'dB', step: 0.5 },
    ],
  },
  COMPRESSOR: {
    label: 'Compressor / Sidechain',
    shortLabel: 'Comp',
    defaultMix: 1,
    params: [
      { name: 'Threshold', min: -48, max: 0, default: -18, unit: 'dB', step: 1 },
      { name: 'Ratio', min: 1, max: 20, default: 4, unit: ':1', step: 0.5 },
      { name: 'Attack', min: 1, max: 100, default: 10, unit: 'ms', step: 1 },
      { name: 'Release', min: 20, max: 500, default: 120, unit: 'ms', step: 5 },
      { name: 'Makeup', min: 0, max: 18, default: 2, unit: 'dB', step: 0.5 },
      { name: 'Sidechain Src', min: 0, max: 24, default: 0, unit: 'Ins', step: 1 },
    ],
  },
  LIMITER: {
    label: 'Master Limiter',
    shortLabel: 'Limit',
    defaultMix: 1,
    params: [
      { name: 'Ceiling', min: -12, max: 0, default: -0.5, unit: 'dB', step: 0.1 },
      { name: 'Gain', min: 0, max: 12, default: 1.5, unit: 'dB', step: 0.5 },
      { name: 'Release', min: 20, max: 400, default: 80, unit: 'ms', step: 5 },
    ],
  },
  SOFT_CLIPPER: {
    label: 'Soft Clipper (Punch)',
    shortLabel: 'Clip',
    defaultMix: 1,
    params: [
      { name: 'Threshold', min: 0.2, max: 1, default: 0.72, unit: '%', step: 0.02 },
      { name: 'Drive', min: 0, max: 1, default: 0.45, unit: '%', step: 0.02 },
      { name: 'Post Gain', min: -6, max: 6, default: 1.5, unit: 'dB', step: 0.5 },
    ],
  },
  REVERB: {
    label: 'Studio Reverb',
    shortLabel: 'Reverb',
    defaultMix: 0.3,
    params: [
      { name: 'Decay', min: 0.3, max: 5, default: 1.8, unit: 's', step: 0.1 },
      { name: 'Damping', min: 1000, max: 14000, default: 6500, unit: 'Hz', step: 100 },
      { name: 'Pre-Delay', min: 0, max: 80, default: 15, unit: 'ms', step: 1 },
    ],
  },
  DELAY: {
    label: 'Tempo Delay',
    shortLabel: 'Delay',
    defaultMix: 0.25,
    params: [
      { name: 'Steps', min: 1, max: 8, default: 3, unit: '16th', step: 1 },
      { name: 'Feedback', min: 0, max: 0.85, default: 0.42, unit: '%', step: 0.02 },
      { name: 'Tone', min: 800, max: 12000, default: 4200, unit: 'Hz', step: 100 },
    ],
  },
  SATURATOR: {
    label: 'Warm Saturator',
    shortLabel: 'Sat',
    defaultMix: 0.6,
    params: [
      { name: 'Drive', min: 0, max: 1, default: 0.35, unit: '%', step: 0.02 },
      { name: 'Tone', min: 1200, max: 16000, default: 8000, unit: 'Hz', step: 100 },
      { name: 'Output', min: -12, max: 6, default: 0, unit: 'dB', step: 0.5 },
    ],
  },
  FILTER: {
    label: 'Resonant Filter',
    shortLabel: 'Filter',
    defaultMix: 1,
    params: [
      { name: 'Mode', min: 0, max: 2, default: 0, unit: '', step: 1 }, // 0=LP, 1=HP, 2=BP
      { name: 'Cutoff', min: 80, max: 18000, default: 3200, unit: 'Hz', step: 20 },
      { name: 'Resonance', min: 0.5, max: 14, default: 2, unit: 'Q', step: 0.2 },
    ],
  },
};

export interface EffectSlot {
  id: number;
  type: EffectType;
  enabled: boolean;
  mix: number; // 0..1
  params: number[];
}

export interface Send {
  target: number; // mixer track index (1..24)
  level: number; // 0..1
}

export interface MixerTrack {
  index: number; // 0 = Master, 1..24 = Insert
  name: string;
  color: number; // -1 for neutral
  volume: number; // 0..1, 0.8 = 0 dB
  pan: number; // -1..1
  muted: boolean;
  solo: boolean;
  effects: EffectSlot[];
  sends: Send[];
  toMaster: boolean;
}

export interface Mixer {
  tracks: MixerTrack[];
}

export type ScaleType =
  | 'MINOR'
  | 'MAJOR'
  | 'HARMONIC_MINOR'
  | 'DORIAN'
  | 'PENTATONIC_MINOR'
  | 'PHRYGIAN'
  | 'CHROMATIC';

export const SCALES: Record<ScaleType, { label: string; intervals: number[] }> = {
  MINOR: { label: 'Natural Minor', intervals: [0, 2, 3, 5, 7, 8, 10] },
  MAJOR: { label: 'Major', intervals: [0, 2, 4, 5, 7, 9, 11] },
  HARMONIC_MINOR: { label: 'Harmonic Minor', intervals: [0, 2, 3, 5, 7, 8, 11] },
  DORIAN: { label: 'Dorian', intervals: [0, 2, 3, 5, 7, 9, 10] },
  PENTATONIC_MINOR: { label: 'Minor Pentatonic', intervals: [0, 3, 5, 7, 10] },
  PHRYGIAN: { label: 'Phrygian', intervals: [0, 1, 3, 5, 7, 8, 10] },
  CHROMATIC: { label: 'Chromatic (All)', intervals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
};

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export interface ScaleSetting {
  root: number; // 0..11 (C..B)
  scale: ScaleType;
}

export interface SampleAsset {
  id: string;
  name: string;
  durationSec: number;
  sampleRate: number;
  peaks: number[]; // 64 normalized 0..1 amplitude buckets for instant waveform rendering
  category: 'Drums' | '808 & Synth' | 'Loops' | 'Vocals' | 'FX' | 'Uploaded';
  packName?: string; // Root folder name for Sound Pack folder imports (e.g. "Metro Drumkit")
  folderPath?: string; // Relative nested folder path (e.g. "Metro Drumkit/808s")
  sourceInstrumentKey?: string; // Stable key for a rendered built-in one-shot instrument
  bpm?: number;
  key?: string;
}

export interface Project {
  formatVersion: number;
  name: string;
  tempo: number; // 10..999 (supports decimals)
  swing: number; // 0..0.75
  scale: ScaleSetting;
  channels: Channel[];
  patterns: Pattern[];
  currentPatternId: number;
  /** Optional quick-switch slots for an A/B groove comparison. */
  variationPair?: PatternVariationPair;
  mixer: Mixer;
  song: Song;
  samples: SampleAsset[];
  nextId: number;
}

export type SnapOption = {
  id: string;
  label: string;
  ticks: number;
};

export const SNAP_OPTIONS: SnapOption[] = [
  { id: 'BAR', label: 'Bar', ticks: TICKS_PER_BAR },
  { id: 'BEAT', label: '1/4', ticks: TICKS_PER_BEAT },
  { id: 'EIGHTH', label: '1/8', ticks: TICKS_PER_BEAT / 2 },
  { id: 'STEP', label: '1/16', ticks: TICKS_PER_STEP },
  { id: 'TRIPLET', label: '1/16T', ticks: TICKS_PER_BEAT / 6 },
  { id: 'THIRTYSECOND', label: '1/32', ticks: TICKS_PER_STEP / 2 },
  { id: 'NONE', label: 'None', ticks: 1 },
];

export type StudioView = 'pattern' | 'pianoroll' | 'playlist' | 'mixer';
export type PlayMode = 'PAT' | 'SONG';

export function faderGain(volume: number): number {
  if (volume <= 0.001) return 0;
  return Math.pow(volume / FADER_UNITY, 2);
}

export function faderDb(volume: number): string {
  if (volume <= 0.001) return '-∞';
  const db = 40 * Math.log10(volume / FADER_UNITY);
  if (Math.abs(db) < 0.05) return '0.0';
  return `${db > 0 ? '+' : ''}${db.toFixed(1)}`;
}

export function formatTickPosition(tick: number): string {
  const safeTick = Math.max(0, Math.floor(tick));
  const bar = Math.floor(safeTick / TICKS_PER_BAR) + 1;
  const beat = Math.floor((safeTick % TICKS_PER_BAR) / TICKS_PER_BEAT) + 1;
  const step = Math.floor((safeTick % TICKS_PER_BEAT) / TICKS_PER_STEP);
  return `${String(bar).padStart(2, '0')}:${beat}:${String(step).padStart(2, '0')}`;
}

export function midiToNoteName(midi: number): string {
  const note = NOTE_NAMES[((midi % 12) + 12) % 12];
  const octave = Math.floor(midi / 12) - 1;
  return `${note}${octave}`;
}

export function isBlackKey(midi: number): boolean {
  const pc = ((midi % 12) + 12) % 12;
  return pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10;
}

export function isPitchInScale(midi: number, setting: ScaleSetting): boolean {
  const pc = (((midi - setting.root) % 12) + 12) % 12;
  return SCALES[setting.scale].intervals.includes(pc);
}

export function songLengthTicks(song: Song): number {
  const maxEnd = song.clips.reduce((acc, c) => Math.max(acc, c.startTick + c.lengthTicks), 0);
  const rounded = Math.ceil(maxEnd / TICKS_PER_BAR) * TICKS_PER_BAR;
  return Math.max(TICKS_PER_BAR * 4, rounded);
}
