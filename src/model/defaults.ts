import {
  Channel,
  Clip,
  CURRENT_FORMAT_VERSION,
  FADER_UNITY,
  Instrument,
  MIXER_INSERTS,
  Mixer,
  MixerTrack,
  Note,
  Pattern,
  PlaylistTrack,
  Project,
  ROOT_PITCH,
  TICKS_PER_BAR,
  TICKS_PER_STEP,
} from './types';
import { createNoteId } from './operations';

function defaultChannels(): Channel[] {
  return [
    {
      id: 1,
      name: 'Kick',
      instrument: { type: 'drum', sound: 'KICK', tune: 0, decay: 0.9, chokeGroup: 0 },
      volume: 0.88,
      pan: 0,
      muted: false,
      solo: false,
      color: 0,
      mixerTrack: 1,
    },
    {
      id: 2,
      name: 'Snare',
      instrument: { type: 'drum', sound: 'SNARE', tune: 0, decay: 0.85, chokeGroup: 0 },
      volume: 0.8,
      pan: 0,
      muted: false,
      solo: false,
      color: 1,
      mixerTrack: 2,
    },
    {
      id: 3,
      name: 'Clap',
      instrument: { type: 'drum', sound: 'CLAP', tune: 0, decay: 0.9, chokeGroup: 0 },
      volume: 0.72,
      pan: -0.08,
      muted: false,
      solo: false,
      color: 2,
      mixerTrack: 2,
    },
    {
      id: 4,
      name: 'Hi-Hat',
      instrument: { type: 'drum', sound: 'HAT_CLOSED', tune: 0, decay: 0.65, chokeGroup: 1 },
      volume: 0.62,
      pan: 0.16,
      muted: false,
      solo: false,
      color: 3,
      mixerTrack: 3,
    },
    {
      id: 5,
      name: 'Open Hat',
      instrument: { type: 'drum', sound: 'HAT_OPEN', tune: 0, decay: 0.85, chokeGroup: 1 },
      volume: 0.54,
      pan: 0.2,
      muted: false,
      solo: false,
      color: 3,
      mixerTrack: 3,
    },
    {
      id: 6,
      name: 'Perc',
      instrument: { type: 'drum', sound: 'PERC', tune: 0, decay: 0.8, chokeGroup: 0 },
      volume: 0.6,
      pan: -0.22,
      muted: false,
      solo: false,
      color: 4,
      mixerTrack: 5,
    },
    {
      id: 7,
      name: 'Chhing',
      instrument: { type: 'drum', sound: 'CHHING', tune: 0, decay: 0.75, chokeGroup: 2 },
      volume: 0.52,
      pan: -0.28,
      muted: false,
      solo: false,
      color: 5,
      mixerTrack: 5,
    },
    {
      id: 8,
      name: '808 Bass',
      instrument: {
        type: 'bass808',
        decay: 1.05,
        glide: 0.085,
        drive: 0.32,
        punch: 0.45,
        tune: 0,
      },
      volume: 0.82,
      pan: 0,
      muted: false,
      solo: false,
      color: 6,
      mixerTrack: 4,
    },
    {
      id: 9,
      name: 'Dark Keys',
      instrument: {
        type: 'synth',
        waveform: 'SAW',
        cutoff: 0.48,
        resonance: 0.22,
        attack: 0.015,
        decay: 0.45,
        sustain: 0.55,
        release: 0.35,
        detune: 10,
        envAmount: 0.35,
      },
      volume: 0.54,
      pan: 0,
      muted: false,
      solo: false,
      color: 7,
      mixerTrack: 6,
    },
  ];
}

const INSERT_NAMES: Record<number, string> = {
  1: 'Kick',
  2: 'Snare/Clap',
  3: 'Hats',
  4: '808 Sub',
  5: 'Perc/Chhing',
  6: 'Keys',
  7: 'Reverb Ret',
  8: 'Delay Ret',
};

const INSERT_COLORS: Record<number, number> = {
  1: 0,
  2: 1,
  3: 3,
  4: 6,
  5: 5,
  6: 7,
  7: 4,
  8: 4,
};

export function createDefaultMixer(): Mixer {
  const tracks: MixerTrack[] = [];
  tracks.push({
    index: 0,
    name: 'Master',
    color: 0,
    volume: FADER_UNITY,
    pan: 0,
    muted: false,
    solo: false,
    toMaster: true,
    sends: [],
    effects: [
      { id: 90, type: 'EQ', enabled: true, mix: 1, params: [90, 1.0, 1400, 0, 1.2, 9000, 1.5] },
      { id: 92, type: 'LIMITER', enabled: true, mix: 1, params: [-0.5, 1.5, 80] },
    ],
  });

  for (let i = 1; i <= MIXER_INSERTS; i++) {
    const base: MixerTrack = {
      index: i,
      name: INSERT_NAMES[i] ?? `Insert ${i}`,
      color: INSERT_COLORS[i] ?? -1,
      volume: FADER_UNITY,
      pan: 0,
      muted: false,
      solo: false,
      toMaster: true,
      sends: [],
      effects: [],
    };
    if (i === 7) {
      base.effects = [
        { id: 93, type: 'REVERB', enabled: true, mix: 1, params: [2.2, 5800, 18] },
      ];
    } else if (i === 8) {
      base.effects = [
        { id: 94, type: 'DELAY', enabled: true, mix: 1, params: [3, 0.44, 3600] },
      ];
    }
    tracks.push(base);
  }
  return { tracks };
}

function defaultPlaylistTracks(): PlaylistTrack[] {
  const names = [
    'Drums',
    '808 Bass',
    'Melody / Keys',
    'Perc & FX',
    'Audio / Vox',
    'Automation',
    'Track 7',
    'Track 8',
    'Track 9',
    'Track 10',
    'Track 11',
    'Track 12',
  ];
  return names.map((name, idx) => ({
    id: idx + 1,
    name,
    muted: false,
    solo: false,
    color: idx % 8,
  }));
}

function makeHits(
  steps: number[],
  velocity = 100,
  pitch = ROOT_PITCH,
  stepTicks = TICKS_PER_STEP
): Note[] {
  return steps.map((s) => ({
    id: createNoteId(),
    startTick: s * stepTicks,
    durationTicks: stepTicks,
    pitch,
    velocity,
    pan: 0,
    finePitch: 0,
  }));
}

export function createEmptyProject(name = 'Untitled Beat'): Project {
  return {
    formatVersion: CURRENT_FORMAT_VERSION,
    name,
    tempo: 140,
    swing: 0,
    scale: { root: 0, scale: 'MINOR' },
    channels: defaultChannels(),
    patterns: [
      {
        id: 10,
        name: 'Pattern 1',
        color: 0,
        lengthSteps: 16,
        stepTicks: TICKS_PER_STEP,
        notes: {},
      },
    ],
    currentPatternId: 10,
    mixer: createDefaultMixer(),
    song: {
      tracks: defaultPlaylistTracks(),
      clips: [
        {
          type: 'pattern',
          id: 20,
          trackId: 1,
          startTick: 0,
          lengthTicks: TICKS_PER_BAR * 4,
          patternId: 10,
          muted: false,
        },
      ],
      loopStart: -1,
      loopEnd: -1,
    },
    samples: [],
    nextId: 200,
  };
}

/**
 * Authentic Jeang-Beat 140 BPM C-minor trap demo beat (8-bar arrangement,
 * gliding 808 slide notes, Reverb/Delay returns, and Kick -> 808 sidechain).
 */
export function createDemoProject(): Project {
  const step = TICKS_PER_STEP;
  const bar = TICKS_PER_BAR;

  const hats: Note[] = [0, 2, 4, 6, 8, 10, 12, 13, 14, 15].map((s) => ({
    id: createNoteId(),
    startTick: s * step,
    durationTicks: step,
    pitch: ROOT_PITCH,
    velocity: s % 4 === 0 ? 102 : s >= 12 ? 68 : 78,
    pan: s % 2 === 0 ? 0.1 : -0.1,
    finePitch: 0,
  }));

  const drumNotes: Record<number, Note[]> = {
    1: makeHits([0, 7, 10], 116),
    2: makeHits([8], 110),
    3: makeHits([8], 84),
    4: hats,
    5: makeHits([14], 76),
    6: makeHits([5, 11], 72),
    7: makeHits([4, 12], 70),
  };

  const bassNotes: Record<number, Note[]> = {
    8: [
      { id: createNoteId(), startTick: 0 * step, durationTicks: 6 * step, pitch: 36, velocity: 114, pan: 0, finePitch: 0 },
      { id: createNoteId(), startTick: 5 * step, durationTicks: 3 * step, pitch: 43, velocity: 105, pan: 0, finePitch: 0, slide: true },
      { id: createNoteId(), startTick: 10 * step, durationTicks: 6 * step, pitch: 39, velocity: 112, pan: 0, finePitch: 0 },
      { id: createNoteId(), startTick: 14 * step, durationTicks: 2 * step, pitch: 36, velocity: 100, pan: 0, finePitch: 0, slide: true },
    ],
  };

  const keysNotes: Record<number, Note[]> = {
    9: [
      // C minor (C4, Eb4, G4)
      { id: createNoteId(), startTick: 0, durationTicks: 8 * step, pitch: 60, velocity: 82, pan: 0, finePitch: 0 },
      { id: createNoteId(), startTick: 0, durationTicks: 8 * step, pitch: 63, velocity: 80, pan: 0, finePitch: 0 },
      { id: createNoteId(), startTick: 0, durationTicks: 8 * step, pitch: 67, velocity: 82, pan: 0, finePitch: 0 },
      // Ab major (Ab3, C4, Eb4)
      { id: createNoteId(), startTick: 8 * step, durationTicks: 8 * step, pitch: 56, velocity: 80, pan: 0, finePitch: 0 },
      { id: createNoteId(), startTick: 8 * step, durationTicks: 8 * step, pitch: 60, velocity: 80, pan: 0, finePitch: 0 },
      { id: createNoteId(), startTick: 8 * step, durationTicks: 8 * step, pitch: 63, velocity: 82, pan: 0, finePitch: 0 },
    ],
  };

  const drumFillNotes: Record<number, Note[]> = {
    1: makeHits([0, 3, 6, 10], 116),
    2: makeHits([8, 12, 14, 15], 106),
    3: makeHits([8], 90),
    4: makeHits([0, 2, 4, 6, 8, 9, 10, 11, 12, 13, 14, 15], 88),
    7: makeHits([0, 4, 8, 12], 82),
  };

  const patterns: Pattern[] = [
    { id: 10, name: 'Drums Main', color: 0, lengthSteps: 16, stepTicks: step, notes: drumNotes },
    { id: 11, name: '808 Glide', color: 6, lengthSteps: 16, stepTicks: step, notes: bassNotes },
    { id: 12, name: 'Dark Chords', color: 7, lengthSteps: 16, stepTicks: step, notes: keysNotes },
    { id: 13, name: 'Drum Fill', color: 2, lengthSteps: 16, stepTicks: step, notes: drumFillNotes },
  ];

  const mixer = createDefaultMixer();
  // Wire Reverb & Delay sends + Kick->808 sidechain compressor + Keys filter
  mixer.tracks = mixer.tracks.map((t) => {
    if (t.index === 2) {
      return { ...t, sends: [{ target: 7, level: 0.22 }] };
    }
    if (t.index === 4) {
      return {
        ...t,
        effects: [
          {
            id: 95,
            type: 'COMPRESSOR',
            enabled: true,
            mix: 1,
            params: [-24, 6, 2, 110, 2, 1], // Sidechain Source = Insert 1 (Kick)
          },
          {
            id: 96,
            type: 'SATURATOR',
            enabled: true,
            mix: 0.45,
            params: [0.35, 3200, 0],
          },
        ],
      };
    }
    if (t.index === 6) {
      return {
        ...t,
        sends: [
          { target: 7, level: 0.38 },
          { target: 8, level: 0.24 },
        ],
        effects: [
          {
            id: 97,
            type: 'EQ',
            enabled: true,
            mix: 1,
            params: [140, -4.5, 1100, 1.5, 1.1, 7500, 2.0],
          },
        ],
      };
    }
    return t;
  });

  const clips: Clip[] = [
    { type: 'pattern', id: 20, trackId: 1, startTick: 0, lengthTicks: 7 * bar, patternId: 10, muted: false },
    { type: 'pattern', id: 24, trackId: 1, startTick: 7 * bar, lengthTicks: 1 * bar, patternId: 13, muted: false },
    { type: 'pattern', id: 21, trackId: 2, startTick: 2 * bar, lengthTicks: 6 * bar, patternId: 11, muted: false },
    { type: 'pattern', id: 22, trackId: 3, startTick: 0, lengthTicks: 8 * bar, patternId: 12, muted: false },
    {
      type: 'automation',
      id: 25,
      trackId: 6,
      startTick: 0,
      lengthTicks: 4 * bar,
      name: 'Keys Vol Swell',
      target: { type: 'mixer_volume', track: 6 },
      points: [
        { tick: 0, value: 0.45 },
        { tick: 2 * bar, value: 0.8 },
        { tick: 4 * bar, value: 0.8 },
      ],
      color: 4,
      muted: false,
    },
  ];

  return {
    formatVersion: CURRENT_FORMAT_VERSION,
    name: 'Phnom Penh Midnight (140)',
    tempo: 140,
    swing: 0.08,
    scale: { root: 0, scale: 'MINOR' },
    channels: defaultChannels(),
    patterns,
    currentPatternId: 10,
    mixer,
    song: {
      tracks: defaultPlaylistTracks(),
      clips,
      loopStart: 0,
      loopEnd: 8 * bar,
    },
    samples: [],
    nextId: 200,
  };
}

export function createKhmerGrooveProject(): Project {
  const base = createEmptyProject('Angkor Pulse (108)');
  const step = TICKS_PER_STEP;
  const bar = TICKS_PER_BAR;

  // Add Skor hand drum channel
  const skorChannel: Channel = {
    id: 10,
    name: 'Skor Drum',
    instrument: { type: 'drum', sound: 'SKOR', tune: 0, decay: 0.9, chokeGroup: 0 },
    volume: 0.85,
    pan: -0.1,
    muted: false,
    solo: false,
    color: 2,
    mixerTrack: 5,
  };

  const grooveNotes: Record<number, Note[]> = {
    1: makeHits([0, 6, 10], 112),
    2: makeHits([4, 12], 96),
    4: makeHits([0, 2, 4, 6, 8, 10, 12, 14], 76),
    7: makeHits([0, 2, 4, 6, 8, 10, 12, 14], 88), // Chhing steady shimmer
    10: makeHits([0, 3, 6, 8, 11, 14], 108), // Skor syncopation
    8: [
      { id: createNoteId(), startTick: 0, durationTicks: 6 * step, pitch: 38, velocity: 108, pan: 0, finePitch: 0 },
      { id: createNoteId(), startTick: 8 * step, durationTicks: 4 * step, pitch: 41, velocity: 102, pan: 0, finePitch: 0 },
      { id: createNoteId(), startTick: 12 * step, durationTicks: 4 * step, pitch: 43, velocity: 104, pan: 0, finePitch: 0 },
    ],
  };

  return {
    ...base,
    tempo: 108,
    swing: 0.14,
    scale: { root: 2, scale: 'PENTATONIC_MINOR' },
    channels: [...base.channels, skorChannel],
    patterns: [
      { id: 10, name: 'Khmer Pulse', color: 0, lengthSteps: 16, stepTicks: step, notes: grooveNotes },
    ],
    song: {
      ...base.song,
      clips: [
        { type: 'pattern', id: 20, trackId: 1, startTick: 0, lengthTicks: 4 * bar, patternId: 10, muted: false },
      ],
    },
  };
}

export interface BrowserSoundItem {
  id: string;
  name: string;
  pack: string;
  category: 'Drums' | '808 & Synth' | 'Khmer' | 'Uploaded';
  subtitle: string;
  color: number;
  instrument: Instrument;
  sampleId?: string;
  peaks: number[];
}

function synthPeaks(seed: number, decay = 0.7): number[] {
  const out: number[] = [];
  for (let i = 0; i < 40; i++) {
    const t = i / 40;
    const env = Math.pow(1 - t, 1.4 / Math.max(0.2, decay));
    const wave = 0.55 + 0.45 * Math.abs(Math.sin((i + 1) * seed * 1.7));
    out.push(Math.max(0.05, Math.min(1, env * wave)));
  }
  return out;
}

export const BUILTIN_BROWSER_SOUNDS: BrowserSoundItem[] = [
  // Drums Pack
  {
    id: 'builtin_kick_punch',
    name: 'JB Punch Kick',
    pack: 'Jeang Core Kit',
    category: 'Drums',
    subtitle: 'Sub-punchy trap kick',
    color: 0,
    instrument: { type: 'drum', sound: 'KICK', tune: 0, decay: 0.9, chokeGroup: 0 },
    peaks: synthPeaks(1.1, 0.8),
  },
  {
    id: 'builtin_kick_tight',
    name: 'Tight Boombap Kick',
    pack: 'Jeang Core Kit',
    category: 'Drums',
    subtitle: 'Short tuned kick (+2st)',
    color: 0,
    instrument: { type: 'drum', sound: 'KICK', tune: 2, decay: 0.55, chokeGroup: 0 },
    peaks: synthPeaks(1.4, 0.45),
  },
  {
    id: 'builtin_snare_crisp',
    name: 'Crisp Studio Snare',
    pack: 'Jeang Core Kit',
    category: 'Drums',
    subtitle: 'Snappy mid-crack snare',
    color: 1,
    instrument: { type: 'drum', sound: 'SNARE', tune: 0, decay: 0.85, chokeGroup: 0 },
    peaks: synthPeaks(2.3, 0.65),
  },
  {
    id: 'builtin_clap_wide',
    name: '3-Tap Studio Clap',
    pack: 'Jeang Core Kit',
    category: 'Drums',
    subtitle: 'Multi-burst trap clap',
    color: 2,
    instrument: { type: 'drum', sound: 'CLAP', tune: 0, decay: 0.9, chokeGroup: 0 },
    peaks: synthPeaks(3.1, 0.7),
  },
  {
    id: 'builtin_hat_closed',
    name: 'Closed Hi-Hat',
    pack: 'Jeang Core Kit',
    category: 'Drums',
    subtitle: 'Choke Group 1 · Crisp',
    color: 3,
    instrument: { type: 'drum', sound: 'HAT_CLOSED', tune: 0, decay: 0.6, chokeGroup: 1 },
    peaks: synthPeaks(4.2, 0.3),
  },
  {
    id: 'builtin_hat_open',
    name: 'Open Hi-Hat',
    pack: 'Jeang Core Kit',
    category: 'Drums',
    subtitle: 'Choke Group 1 · Shimmer',
    color: 3,
    instrument: { type: 'drum', sound: 'HAT_OPEN', tune: 0, decay: 0.85, chokeGroup: 1 },
    peaks: synthPeaks(4.8, 0.9),
  },
  {
    id: 'builtin_rim',
    name: 'Wood Rimshot',
    pack: 'Jeang Core Kit',
    category: 'Drums',
    subtitle: 'Dry rim click',
    color: 4,
    instrument: { type: 'drum', sound: 'RIM', tune: 0, decay: 0.7, chokeGroup: 0 },
    peaks: synthPeaks(5.5, 0.25),
  },
  {
    id: 'builtin_tom',
    name: 'Floor Tom',
    pack: 'Jeang Core Kit',
    category: 'Drums',
    subtitle: 'Deep resonant tom',
    color: 4,
    instrument: { type: 'drum', sound: 'TOM', tune: -2, decay: 0.85, chokeGroup: 0 },
    peaks: synthPeaks(6.1, 0.75),
  },
  {
    id: 'builtin_crash',
    name: 'Crash Cymbal',
    pack: 'Jeang Core Kit',
    category: 'Drums',
    subtitle: 'Wide metallic crash',
    color: 3,
    instrument: { type: 'drum', sound: 'CRASH', tune: 0, decay: 1.0, chokeGroup: 0 },
    peaks: synthPeaks(7.4, 1.0),
  },
  {
    id: 'builtin_perc',
    name: 'Perc Pop',
    pack: 'Jeang Core Kit',
    category: 'Drums',
    subtitle: 'Syncopated perc hit',
    color: 4,
    instrument: { type: 'drum', sound: 'PERC', tune: 0, decay: 0.75, chokeGroup: 0 },
    peaks: synthPeaks(8.2, 0.4),
  },
  {
    id: 'builtin_shaker',
    name: 'Silky Shaker',
    pack: 'Jeang Core Kit',
    category: 'Drums',
    subtitle: 'High-end groove shaker',
    color: 3,
    instrument: { type: 'drum', sound: 'SHAKER', tune: 0, decay: 0.7, chokeGroup: 0 },
    peaks: synthPeaks(9.0, 0.45),
  },
  // Khmer Pack
  {
    id: 'builtin_khmer_chhing',
    name: 'Khmer Chhing',
    pack: 'Khmer Percussion',
    category: 'Khmer',
    subtitle: 'Bronze finger cymbal · Draft synth',
    color: 0,
    instrument: { type: 'drum', sound: 'CHHING', tune: 0, decay: 0.8, chokeGroup: 2 },
    peaks: synthPeaks(10.3, 0.85),
  },
  {
    id: 'builtin_khmer_skor',
    name: 'Khmer Skor',
    pack: 'Khmer Percussion',
    category: 'Khmer',
    subtitle: 'Goblet hand drum · Draft synth',
    color: 2,
    instrument: { type: 'drum', sound: 'SKOR', tune: 0, decay: 0.9, chokeGroup: 0 },
    peaks: synthPeaks(11.1, 0.72),
  },
  // 808 & Synths Pack
  {
    id: 'builtin_808_glide',
    name: 'SpinZ Glide 808',
    pack: '808 & Synths',
    category: '808 & Synth',
    subtitle: 'Punchy driven sub with glide',
    color: 6,
    instrument: { type: 'bass808', decay: 1.15, glide: 0.09, drive: 0.38, punch: 0.5, tune: 0 },
    peaks: synthPeaks(1.8, 0.95),
  },
  {
    id: 'builtin_808_clean',
    name: 'Pure Sub 808',
    pack: '808 & Synths',
    category: '808 & Synth',
    subtitle: 'Deep clean sustained sub',
    color: 6,
    instrument: { type: 'bass808', decay: 1.8, glide: 0.06, drive: 0.1, punch: 0.25, tune: 0 },
    peaks: synthPeaks(1.3, 1.0),
  },
  {
    id: 'builtin_synth_keys',
    name: 'Dark Saw Keys',
    pack: '808 & Synths',
    category: '808 & Synth',
    subtitle: 'Detuned dual-osc poly synth',
    color: 7,
    instrument: {
      type: 'synth',
      waveform: 'SAW',
      cutoff: 0.5,
      resonance: 0.24,
      attack: 0.015,
      decay: 0.45,
      sustain: 0.55,
      release: 0.35,
      detune: 12,
      envAmount: 0.35,
    },
    peaks: synthPeaks(3.7, 0.88),
  },
  {
    id: 'builtin_synth_pluck',
    name: 'Gold Pluck Lead',
    pack: '808 & Synths',
    category: '808 & Synth',
    subtitle: 'Short resonant triangle pluck',
    color: 0,
    instrument: {
      type: 'synth',
      waveform: 'TRIANGLE',
      cutoff: 0.68,
      resonance: 0.35,
      attack: 0.005,
      decay: 0.22,
      sustain: 0.12,
      release: 0.18,
      detune: 8,
      envAmount: 0.55,
    },
    peaks: synthPeaks(5.2, 0.48),
  },
  {
    id: 'builtin_synth_pad',
    name: 'Velvet Pad',
    pack: '808 & Synths',
    category: '808 & Synth',
    subtitle: 'Warm lush slow-attack pad',
    color: 5,
    instrument: {
      type: 'synth',
      waveform: 'SQUARE',
      cutoff: 0.36,
      resonance: 0.18,
      attack: 0.22,
      decay: 0.65,
      sustain: 0.78,
      release: 0.8,
      detune: 18,
      envAmount: 0.22,
    },
    peaks: synthPeaks(2.9, 1.0),
  },
];
