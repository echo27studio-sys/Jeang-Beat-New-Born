import {
  AutoPoint,
  AutomationTarget,
  CURRENT_FORMAT_VERSION,
  Channel,
  Clip,
  DrumSound,
  EFFECT_DEFINITIONS,
  EffectSlot,
  EffectType,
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
  SCALES,
  SampleAsset,
  ScaleSetting,
  ScaleType,
  Send,
  PatternVariationPair,
  TICKS_PER_BAR,
  TICKS_PER_STEP,
  Waveform,
  clampTempo,
  defaultInstrumentPitch,
} from './types';
import { createDefaultMixer } from './defaults';
import { base64ToArrayBuffer } from './sampleDb';

export interface ParsedJbeatResult {
  project: Project;
  embeddedAudio: Map<string, ArrayBuffer>;
  zipFilesByName: Map<string, ArrayBuffer>;
}

const VALID_DRUM_SOUNDS: DrumSound[] = [
  'KICK',
  'SNARE',
  'CLAP',
  'HAT_CLOSED',
  'HAT_OPEN',
  'RIM',
  'TOM',
  'CRASH',
  'PERC',
  'SHAKER',
  'CHHING',
  'SKOR',
];

const VALID_EFFECT_TYPES: EffectType[] = [
  'EQ',
  'COMPRESSOR',
  'LIMITER',
  'SOFT_CLIPPER',
  'REVERB',
  'DELAY',
  'SATURATOR',
  'FILTER',
];

const VALID_SCALES = Object.keys(SCALES) as ScaleType[];
const AUDIO_EXT_RE = /\.(wav|mp3|ogg|m4a|flac|aac|aif|aiff|webm|opus)$/i;

let codecNoteCounter = 1;
function nextNoteId(): string {
  return `jn_${Date.now().toString(36)}_${(codecNoteCounter++).toString(36)}`;
}

function finiteNum(value: unknown, fallback: number, min?: number, max?: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  let out = n;
  if (min !== undefined && out < min) out = min;
  if (max !== undefined && out > max) out = max;
  return out;
}

export function normalizeSampleLookupKey(nameOrPath: string): string {
  const base = nameOrPath.replace(/\\/g, '/').split('/').pop() ?? nameOrPath;
  return base.replace(/\.[^.]+$/, '').trim().toLowerCase();
}

function normalizeDrumSound(raw: unknown): DrumSound {
  const s = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  if ((VALID_DRUM_SOUNDS as string[]).includes(s)) {
    return s as DrumSound;
  }
  if (s.includes('KICK') || s === 'BD') return 'KICK';
  if (s.includes('SNARE') || s === 'SD') return 'SNARE';
  if (s.includes('CLAP') || s === 'CP') return 'CLAP';
  if (s.includes('OPEN') && s.includes('HAT')) return 'HAT_OPEN';
  if (s === 'OH' || s === 'OHAT') return 'HAT_OPEN';
  if (s.includes('HAT') || s === 'CH' || s === 'HH' || s === 'HIHAT') return 'HAT_CLOSED';
  if (s.includes('RIM')) return 'RIM';
  if (s.includes('TOM')) return 'TOM';
  if (s.includes('CRASH') || s.includes('CYM')) return 'CRASH';
  if (s.includes('SHAKER')) return 'SHAKER';
  if (s.includes('CHHING') || s.includes('CHING')) return 'CHHING';
  if (s.includes('SKOR')) return 'SKOR';
  if (s.includes('PERC')) return 'PERC';
  return 'KICK';
}

function normalizeWaveform(raw: unknown): Waveform {
  const s = String(raw ?? '').trim().toUpperCase();
  if (s === 'SAW' || s === 'SAWTOOTH') return 'SAW';
  if (s === 'SQUARE' || s === 'SQR') return 'SQUARE';
  if (s === 'TRIANGLE' || s === 'TRI') return 'TRIANGLE';
  if (s === 'SINE' || s === 'SIN') return 'SINE';
  return 'SAW';
}

function normalizeInstrument(raw: any): Instrument {
  if (!raw || typeof raw !== 'object') {
    return { type: 'drum', sound: 'KICK', tune: 0, decay: 0.85, chokeGroup: 0 };
  }

  const rawType = String(raw.type ?? raw.kind ?? raw.instrumentType ?? '')
    .trim()
    .toLowerCase();
  const shortType = rawType.includes('.') ? rawType.split('.').pop() ?? rawType : rawType;

  if (
    shortType === 'sampler' ||
    shortType === 'sample' ||
    shortType === 'audiosample' ||
    shortType === 'samplerinstrument' ||
    (!shortType && (raw.sampleId || raw.samplePath || raw.path || raw.uri))
  ) {
    const sampleId = String(
      raw.sampleId ?? raw.samplePath ?? raw.path ?? raw.uri ?? raw.file ?? raw.fileName ?? ''
    ).trim();
    return {
      type: 'sampler',
      sampleId,
      rootPitch: Math.round(finiteNum(raw.rootPitch, ROOT_PITCH, 0, 127)),
      tune: finiteNum(raw.tune, 0, -24, 24),
      decay: finiteNum(raw.decay, 1, 0.05, 1),
    };
  }

  if (
    shortType === 'bass808' ||
    shortType === '808' ||
    shortType === 'bass_808' ||
    shortType === 'sub808' ||
    shortType === 'bass'
  ) {
    return {
      type: 'bass808',
      decay: finiteNum(raw.decay, 1.05, 0.1, 4),
      glide: finiteNum(raw.glide, 0.08, 0, 0.5),
      drive: finiteNum(raw.drive, 0.32, 0, 1),
      punch: finiteNum(raw.punch, 0.45, 0, 1),
      tune: finiteNum(raw.tune, 0, -12, 12),
    };
  }

  if (
    shortType === 'synth' ||
    shortType === 'subsynth' ||
    shortType === 'synthesizer' ||
    shortType === 'poly' ||
    (!shortType && raw.waveform)
  ) {
    return {
      type: 'synth',
      waveform: normalizeWaveform(raw.waveform),
      cutoff: finiteNum(raw.cutoff, 0.5, 0, 1),
      resonance: finiteNum(raw.resonance, 0.22, 0, 1),
      attack: finiteNum(raw.attack, 0.015, 0.002, 2),
      decay: finiteNum(raw.decay, 0.45, 0.02, 3),
      sustain: finiteNum(raw.sustain, 0.55, 0, 1),
      release: finiteNum(raw.release, 0.35, 0.02, 4),
      detune: finiteNum(raw.detune, 10, 0, 50),
      envAmount: finiteNum(raw.envAmount, 0.35, 0, 1),
    };
  }

  return {
    type: 'drum',
    sound: normalizeDrumSound(raw.sound ?? raw.drumSound ?? raw.name),
    tune: finiteNum(raw.tune, 0, -24, 24),
    decay: finiteNum(raw.decay, 0.85, 0.05, 1.5),
    chokeGroup: Math.round(finiteNum(raw.chokeGroup, 0, 0, 16)),
  };
}

function normalizeEffectType(raw: unknown): EffectType | null {
  const s = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  if ((VALID_EFFECT_TYPES as string[]).includes(s)) return s as EffectType;
  if (s.includes('EQ')) return 'EQ';
  if (s.includes('COMP')) return 'COMPRESSOR';
  if (s.includes('LIMIT')) return 'LIMITER';
  if (s.includes('CLIP')) return 'SOFT_CLIPPER';
  if (s.includes('REVERB') || s.includes('VERB')) return 'REVERB';
  if (s.includes('DELAY') || s.includes('ECHO')) return 'DELAY';
  if (s.includes('SAT') || s.includes('DRIVE') || s.includes('DIST')) return 'SATURATOR';
  if (s.includes('FILT')) return 'FILTER';
  return null;
}

function normalizeEffectSlot(raw: any, fallbackId: number): EffectSlot | null {
  if (!raw || typeof raw !== 'object') return null;
  const type = normalizeEffectType(raw.type ?? raw.effectType);
  if (!type) return null;
  const def = EFFECT_DEFINITIONS[type];
  const rawParams = Array.isArray(raw.params) ? raw.params : [];
  const params = def.params.map((pDef, idx) =>
    finiteNum(rawParams[idx], pDef.default, pDef.min, pDef.max)
  );
  return {
    id: Math.round(finiteNum(raw.id, fallbackId, 1)),
    type,
    enabled: raw.enabled !== false,
    mix: finiteNum(raw.mix, def.defaultMix, 0, 1),
    params,
  };
}

function normalizeMixer(rawMixer: any): Mixer {
  const base = createDefaultMixer();
  const byIndex = new Map<number, MixerTrack>();
  for (const t of base.tracks) {
    byIndex.set(t.index, { ...t, effects: [...t.effects], sends: [...t.sends] });
  }

  let rawTracks: any[] = [];
  if (rawMixer && typeof rawMixer === 'object') {
    if (Array.isArray(rawMixer.tracks)) {
      rawTracks = rawMixer.tracks;
    } else {
      if (rawMixer.master && typeof rawMixer.master === 'object') {
        rawTracks.push({ ...rawMixer.master, index: 0 });
      }
      if (Array.isArray(rawMixer.inserts)) {
        rawMixer.inserts.forEach((ins: any, i: number) => {
          rawTracks.push({ ...ins, index: ins?.index ?? i + 1 });
        });
      }
    }
  }

  let fxIdFallback = 500;
  for (let i = 0; i < rawTracks.length; i++) {
    const rt = rawTracks[i];
    if (!rt || typeof rt !== 'object') continue;
    const idx = Math.round(finiteNum(rt.index ?? rt.id, i, 0, MIXER_INSERTS));
    const defaults = byIndex.get(idx) ?? {
      index: idx,
      name: idx === 0 ? 'Master' : `Insert ${idx}`,
      color: idx === 0 ? 0 : -1,
      volume: FADER_UNITY,
      pan: 0,
      muted: false,
      solo: false,
      toMaster: true,
      sends: [],
      effects: [],
    };

    const effects: EffectSlot[] = Array.isArray(rt.effects)
      ? rt.effects
          .map((e: any) => normalizeEffectSlot(e, fxIdFallback++))
          .filter((e: EffectSlot | null): e is EffectSlot => e !== null)
      : defaults.effects;

    const sends: Send[] = Array.isArray(rt.sends)
      ? rt.sends
          .filter((s: any) => s && typeof s === 'object')
          .map((s: any) => ({
            target: Math.round(finiteNum(s.target ?? s.to, -1, 0, MIXER_INSERTS)),
            level: finiteNum(s.level ?? s.amount, 0, 0, 1),
          }))
          .filter((s: Send) => s.target > 0 && s.target !== idx && s.level > 0)
      : [];

    byIndex.set(idx, {
      index: idx,
      name: typeof rt.name === 'string' && rt.name.trim() ? rt.name : defaults.name,
      color: Math.round(finiteNum(rt.color, defaults.color, -1, 32)),
      volume: finiteNum(rt.volume, FADER_UNITY, 0, 1.25),
      pan: finiteNum(rt.pan, 0, -1, 1),
      muted: Boolean(rt.muted),
      solo: idx === 0 ? false : Boolean(rt.solo),
      toMaster: idx === 0 ? true : rt.toMaster !== false,
      sends,
      effects,
    });
  }

  const tracks = Array.from(byIndex.values()).sort((a, b) => a.index - b.index);
  return { tracks };
}

function normalizeScale(rawScale: any): ScaleSetting {
  if (typeof rawScale === 'string') {
    const upper = rawScale.trim().toUpperCase() as ScaleType;
    return {
      root: 0,
      scale: VALID_SCALES.includes(upper) ? upper : 'MINOR',
    };
  }
  if (rawScale && typeof rawScale === 'object') {
    const upper = String(rawScale.scale ?? 'MINOR').trim().toUpperCase() as ScaleType;
    return {
      root: ((Math.round(finiteNum(rawScale.root, 0)) % 12) + 12) % 12,
      scale: VALID_SCALES.includes(upper) ? upper : 'MINOR',
    };
  }
  return { root: 0, scale: 'MINOR' };
}

function normalizeClip(raw: any, fallbackId: number, fallbackPatternId: number): Clip | null {
  if (!raw || typeof raw !== 'object') return null;
  const rawType = String(raw.type ?? raw.clipType ?? '').trim().toLowerCase();
  const shortType = rawType.includes('.') ? rawType.split('.').pop() ?? rawType : rawType;

  const id = Math.round(finiteNum(raw.id, fallbackId, 1));
  const trackId = Math.round(finiteNum(raw.trackId ?? raw.lane ?? raw.track, 1, 1));
  const startTick = Math.max(0, Math.round(finiteNum(raw.startTick, 0, 0)));
  const lengthTicks = Math.max(TICKS_PER_STEP, Math.round(finiteNum(raw.lengthTicks, TICKS_PER_BAR, TICKS_PER_STEP)));
  const muted = Boolean(raw.muted);

  if (shortType.includes('audio') || (!shortType && (raw.sampleId || raw.samplePath))) {
    const sampleId = String(raw.sampleId ?? raw.samplePath ?? raw.path ?? raw.file ?? '').trim();
    if (!sampleId) return null;
    const rawMixerTrack =
      raw.mixerTrack !== undefined && raw.mixerTrack !== null && raw.mixerTrack !== ''
        ? Math.round(finiteNum(raw.mixerTrack, -1, 0, MIXER_INSERTS))
        : undefined;
    const rawOffset =
      raw.sourceOffsetSec !== undefined && raw.sourceOffsetSec !== null
        ? finiteNum(raw.sourceOffsetSec, 0, 0, 36000)
        : undefined;
    return {
      type: 'audio',
      id,
      trackId,
      startTick,
      lengthTicks,
      sampleId,
      name: String(raw.name ?? (normalizeSampleLookupKey(sampleId) || 'Audio Clip')),
      gain: finiteNum(raw.gain, 0.9, 0, 2),
      ...(finiteNum(raw.fadeInSec, 0, 0, 3600) > 0
        ? { fadeInSec: finiteNum(raw.fadeInSec, 0, 0, 3600) }
        : {}),
      ...(finiteNum(raw.fadeOutSec, 0, 0, 3600) > 0
        ? { fadeOutSec: finiteNum(raw.fadeOutSec, 0, 0, 3600) }
        : {}),
      color: Math.round(finiteNum(raw.color, 3, 0, 32)),
      muted,
      ...(rawMixerTrack !== undefined && rawMixerTrack >= 0 ? { mixerTrack: rawMixerTrack } : {}),
      ...(rawOffset !== undefined && rawOffset > 0 ? { sourceOffsetSec: rawOffset } : {}),
    };
  }

  if (shortType.includes('auto') || (!shortType && Array.isArray(raw.points) && raw.target)) {
    const points: AutoPoint[] = Array.isArray(raw.points)
      ? raw.points
          .filter((pt: any) => pt && typeof pt === 'object')
          .map((pt: any) => ({
            tick: Math.max(0, Math.round(finiteNum(pt.tick, 0, 0))),
            value: finiteNum(pt.value, 0.8, 0, 1),
          }))
          .sort((a: AutoPoint, b: AutoPoint) => a.tick - b.tick)
      : [
          { tick: 0, value: 0.8 },
          { tick: lengthTicks, value: 0.8 },
        ];
    const target: AutomationTarget =
      raw.target && typeof raw.target === 'object' && typeof raw.target.type === 'string'
        ? raw.target
        : { type: 'mixer_volume', track: 1 };
    return {
      type: 'automation',
      id,
      trackId,
      startTick,
      lengthTicks,
      name: String(raw.name ?? 'Automation'),
      target,
      points,
      color: Math.round(finiteNum(raw.color, 4, 0, 32)),
      muted,
    };
  }

  return {
    type: 'pattern',
    id,
    trackId,
    startTick,
    lengthTicks,
    patternId: Math.round(finiteNum(raw.patternId, fallbackPatternId, 1)),
    muted,
  };
}

function normalizeNote(n: any, fallbackPitch: number, fallbackDur: number): Note {
  return {
    id: typeof n?.id === 'string' && n.id.length > 0 ? n.id : nextNoteId(),
    startTick: Math.max(0, Math.round(finiteNum(n?.startTick, 0, 0))),
    durationTicks: Math.max(6, Math.round(finiteNum(n?.durationTicks, fallbackDur, 6))),
    pitch: Math.round(finiteNum(n?.pitch, fallbackPitch, 0, 127)),
    velocity: Math.round(finiteNum(n?.velocity, 100, 1, 127)),
    pan: finiteNum(n?.pan, 0, -1, 1),
    finePitch: finiteNum(n?.finePitch, 0, -100, 100),
    slide: Boolean(n?.slide),
  };
}

export function normalizeProject(parsed: any): Project {
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid .jbeat JSON file.');
  }
  if (!Array.isArray(parsed.channels) || !Array.isArray(parsed.patterns)) {
    throw new Error('Missing channels or patterns in .jbeat project.');
  }

  // 1. Normalize Channels
  const channels: Channel[] = parsed.channels
    .filter((c: any) => c && typeof c === 'object')
    .map((c: any, idx: number) => {
      const instrument = normalizeInstrument(c.instrument);
      const channelSwing =
        c.swing === undefined || c.swing === null || c.swing === ''
          ? undefined
          : finiteNum(c.swing, 0, 0, 0.75);
      return {
        id: Math.round(finiteNum(c.id, idx + 1, 1)),
        name: typeof c.name === 'string' && c.name.trim() ? c.name : `Channel ${idx + 1}`,
        instrument,
        volume: finiteNum(c.volume, 0.8, 0, 1.2),
        pan: finiteNum(c.pan, 0, -1, 1),
        muted: Boolean(c.muted),
        solo: Boolean(c.solo),
        color: Math.round(finiteNum(c.color, idx % 8, 0, 32)),
        mixerTrack: Math.round(finiteNum(c.mixerTrack, Math.min(MIXER_INSERTS, idx + 1), 0, MIXER_INSERTS)),
        ...(channelSwing !== undefined ? { swing: channelSwing } : {}),
      };
    });

  if (channels.length === 0) {
    channels.push({
      id: 1,
      name: 'Kick',
      instrument: { type: 'drum', sound: 'KICK', tune: 0, decay: 0.9, chokeGroup: 0 },
      volume: 0.85,
      pan: 0,
      muted: false,
      solo: false,
      color: 0,
      mixerTrack: 1,
    });
  }

  const channelById = new Map(channels.map((c) => [c.id, c]));

  // 2. Normalize Patterns
  const patterns: Pattern[] = parsed.patterns
    .filter((p: any) => p && typeof p === 'object')
    .map((p: any, idx: number) => {
      const stepTicks = Math.max(6, Math.round(finiteNum(p.stepTicks, TICKS_PER_STEP, 6, 96)));
      const lengthSteps = Math.max(4, Math.round(finiteNum(p.lengthSteps, 16, 4, 256)));
      const notes: Record<number, Note[]> = {};

      if (p.notes && typeof p.notes === 'object' && !Array.isArray(p.notes)) {
        for (const [cidKey, arr] of Object.entries(p.notes)) {
          const cid = Number(cidKey);
          if (!Number.isFinite(cid) || !Array.isArray(arr)) continue;
          const ch = channelById.get(cid);
          const fallbackPitch = ch ? defaultInstrumentPitch(ch.instrument) : ROOT_PITCH;
          notes[cid] = arr
            .filter((n: any) => n && typeof n === 'object')
            .map((n: any) => normalizeNote(n, fallbackPitch, stepTicks))
            .sort((a, b) => a.startTick - b.startTick);
        }
      } else if (Array.isArray(p.notes)) {
        for (const entry of p.notes) {
          if (!entry || typeof entry !== 'object') continue;
          const cid = Number(entry.channelId);
          if (!Number.isFinite(cid) || !Array.isArray(entry.notes)) continue;
          const ch = channelById.get(cid);
          const fallbackPitch = ch ? defaultInstrumentPitch(ch.instrument) : ROOT_PITCH;
          notes[cid] = entry.notes
            .filter((n: any) => n && typeof n === 'object')
            .map((n: any) => normalizeNote(n, fallbackPitch, stepTicks))
            .sort((a: Note, b: Note) => a.startTick - b.startTick);
        }
      } else if (p.steps && typeof p.steps === 'object') {
        // Legacy boolean step grid support
        for (const [cidKey, stepArr] of Object.entries(p.steps)) {
          const cid = Number(cidKey);
          if (!Number.isFinite(cid) || !Array.isArray(stepArr)) continue;
          const ch = channelById.get(cid);
          const fallbackPitch = ch ? defaultInstrumentPitch(ch.instrument) : ROOT_PITCH;
          const converted: Note[] = [];
          stepArr.forEach((on: unknown, stepIdx: number) => {
            if (on) {
              converted.push(
                normalizeNote(
                  { startTick: stepIdx * stepTicks, durationTicks: stepTicks, pitch: fallbackPitch },
                  fallbackPitch,
                  stepTicks
                )
              );
            }
          });
          notes[cid] = converted;
        }
      }

      return {
        id: Math.round(finiteNum(p.id, idx + 10, 1)),
        name: typeof p.name === 'string' && p.name.trim() ? p.name : `Pattern ${idx + 1}`,
        color: Math.round(finiteNum(p.color, idx % 8, 0, 32)),
        lengthSteps,
        stepTicks,
        notes,
      };
    });

  if (patterns.length === 0) {
    patterns.push({
      id: 10,
      name: 'Pattern 1',
      color: 0,
      lengthSteps: 16,
      stepTicks: TICKS_PER_STEP,
      notes: {},
    });
  }

  const rawCurrentPatId = Math.round(finiteNum(parsed.currentPatternId, patterns[0].id, 1));
  const currentPatternId = patterns.some((p) => p.id === rawCurrentPatId)
    ? rawCurrentPatId
    : patterns[0].id;
  const rawVariationPair = parsed.variationPair && typeof parsed.variationPair === 'object'
    ? parsed.variationPair
    : {};
  const normalizeVariationSlot = (value: unknown): number | null => {
    if (value === null || value === undefined || value === '') return null;
    const id = Math.round(finiteNum(value, -1, 1));
    return patterns.some((p) => p.id === id) ? id : null;
  };
  const variationPair: PatternVariationPair = {
    a: normalizeVariationSlot(rawVariationPair.a),
    b: normalizeVariationSlot(rawVariationPair.b),
  };

  // 3. Normalize Mixer
  const mixer = normalizeMixer(parsed.mixer);

  // 4. Normalize Song (Playlist Tracks & Clips)
  const rawTracks: any[] = Array.isArray(parsed.song?.tracks) ? parsed.song.tracks : [];
  const tracks: PlaylistTrack[] = rawTracks
    .filter((t) => t && typeof t === 'object')
    .map((t, idx) => {
      const rawTrackMixer =
        t.mixerTrack !== undefined && t.mixerTrack !== null && t.mixerTrack !== ''
          ? Math.round(finiteNum(t.mixerTrack, -1, 0, MIXER_INSERTS))
          : undefined;
      return {
        id: Math.round(finiteNum(t.id, idx + 1, 1)),
        name: typeof t.name === 'string' && t.name.trim() ? t.name : `Track ${idx + 1}`,
        muted: Boolean(t.muted),
        solo: Boolean(t.solo),
        color: Math.round(finiteNum(t.color, idx % 8, 0, 32)),
        ...(rawTrackMixer !== undefined && rawTrackMixer >= 0
          ? { mixerTrack: rawTrackMixer }
          : {}),
      };
    });

  if (tracks.length === 0) {
    for (let i = 0; i < 6; i++) {
      tracks.push({
        id: i + 1,
        name: `Track ${i + 1}`,
        muted: false,
        solo: false,
        color: i % 8,
      });
    }
  }

  const rawClips: any[] = Array.isArray(parsed.song?.clips) ? parsed.song.clips : [];
  let clipIdFallback = 20;
  const clips: Clip[] = rawClips
    .map((c) => normalizeClip(c, clipIdFallback++, patterns[0].id))
    .filter((c): c is Clip => c !== null);

  // Ensure every clip's trackId exists in song.tracks
  const trackIds = new Set(tracks.map((t) => t.id));
  for (const clip of clips) {
    if (!trackIds.has(clip.trackId)) {
      trackIds.add(clip.trackId);
      tracks.push({
        id: clip.trackId,
        name: `Track ${clip.trackId}`,
        muted: false,
        solo: false,
        color: tracks.length % 8,
      });
    }
  }

  // 5. Normalize Samples & discover any sampleId referenced by channels/clips
  const sampleMap = new Map<string, SampleAsset>();
  const rawSamples: any[] = Array.isArray(parsed.samples) ? parsed.samples : [];
  for (const s of rawSamples) {
    if (!s || typeof s !== 'object') continue;
    const id = String(s.id ?? '').trim();
    if (!id) continue;
    const peaks =
      Array.isArray(s.peaks) && s.peaks.length > 0
        ? s.peaks.map((v: unknown) => finiteNum(v, 0.25, 0.02, 1))
        : Array.from({ length: 48 }, () => 0.25);
    sampleMap.set(id, {
      id,
      name: typeof s.name === 'string' && s.name.trim() ? s.name : normalizeSampleLookupKey(id) || 'Sample',
      durationSec: finiteNum(s.durationSec, 1, 0.02, 600),
      sampleRate: Math.round(finiteNum(s.sampleRate, 44100, 8000, 192000)),
      peaks,
      category: s.category ?? 'Uploaded',
      packName: typeof s.packName === 'string' ? s.packName : undefined,
      folderPath: typeof s.folderPath === 'string' ? s.folderPath : undefined,
      sourceInstrumentKey:
        typeof s.sourceInstrumentKey === 'string' &&
        s.sourceInstrumentKey.startsWith('builtin-drum-v1:') &&
        s.sourceInstrumentKey.length <= 160
          ? s.sourceInstrumentKey
          : undefined,
      bpm: Number.isFinite(Number(s.bpm)) ? Number(s.bpm) : undefined,
      key: typeof s.key === 'string' ? s.key : undefined,
    });
  }

  for (const ch of channels) {
    if (ch.instrument.type === 'sampler' && ch.instrument.sampleId && !sampleMap.has(ch.instrument.sampleId)) {
      sampleMap.set(ch.instrument.sampleId, {
        id: ch.instrument.sampleId,
        name: ch.name || normalizeSampleLookupKey(ch.instrument.sampleId) || 'Sample',
        durationSec: 1,
        sampleRate: 44100,
        peaks: Array.from({ length: 48 }, () => 0.25),
        category: 'Uploaded',
      });
    }
  }
  for (const clip of clips) {
    if (clip.type === 'audio' && clip.sampleId && !sampleMap.has(clip.sampleId)) {
      sampleMap.set(clip.sampleId, {
        id: clip.sampleId,
        name: clip.name || normalizeSampleLookupKey(clip.sampleId) || 'Audio Clip',
        durationSec: 1,
        sampleRate: 44100,
        peaks: Array.from({ length: 48 }, () => 0.25),
        category: 'Uploaded',
      });
    }
  }

  // Compute safe nextId higher than any existing ID
  let maxId = 199;
  channels.forEach((c) => (maxId = Math.max(maxId, c.id)));
  patterns.forEach((p) => (maxId = Math.max(maxId, p.id)));
  tracks.forEach((t) => (maxId = Math.max(maxId, t.id)));
  clips.forEach((c) => (maxId = Math.max(maxId, c.id)));
  mixer.tracks.forEach((t) => t.effects.forEach((e) => (maxId = Math.max(maxId, e.id))));

  return {
    formatVersion: CURRENT_FORMAT_VERSION,
    name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name : 'Imported Beat',
    tempo: clampTempo(finiteNum(parsed.tempo, 140)),
    swing: finiteNum(parsed.swing, 0, 0, 0.75),
    scale: normalizeScale(parsed.scale),
    channels,
    patterns,
    currentPatternId,
    variationPair,
    mixer,
    song: {
      tracks,
      clips,
      loopStart: Math.round(finiteNum(parsed.song?.loopStart, -1, -1)),
      loopEnd: Math.round(finiteNum(parsed.song?.loopEnd, -1, -1)),
    },
    samples: Array.from(sampleMap.values()),
    nextId: Math.max(maxId + 1, Math.round(finiteNum(parsed.nextId, 200, 200))),
  };
}

export function serializeJbeatWithSamples(
  project: Project,
  embeddedSamples?: Record<string, string>
): string {
  const payload: Record<string, unknown> = {
    ...project,
    formatVersion: CURRENT_FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    generator: 'Jeang-Beat 3.0 Web Studio',
  };
  if (embeddedSamples && Object.keys(embeddedSamples).length > 0) {
    payload.embeddedSamples = embeddedSamples;
  }
  return JSON.stringify(payload, null, 2);
}

export function parseJbeatString(raw: string): ParsedJbeatResult {
  const cleaned = raw.replace(/^\uFEFF/, '').trim();
  const parsed = JSON.parse(cleaned);
  const project = normalizeProject(parsed);
  const embeddedAudio = new Map<string, ArrayBuffer>();

  // 1. Decode top-level embeddedSamples: { [sampleId]: base64 }
  if (parsed.embeddedSamples && typeof parsed.embeddedSamples === 'object') {
    for (const [id, b64] of Object.entries(parsed.embeddedSamples)) {
      if (typeof b64 === 'string' && b64.length > 0) {
        try {
          embeddedAudio.set(id, base64ToArrayBuffer(b64));
        } catch {
          // skip corrupt base64 entry
        }
      }
    }
  }

  // 2. Also decode any inline audioBase64 / dataUrl attached directly to sample items
  if (Array.isArray(parsed.samples)) {
    for (const s of parsed.samples) {
      if (!s || typeof s !== 'object' || !s.id) continue;
      const inline = s.audioBase64 ?? s.dataUrl ?? s.base64;
      if (typeof inline === 'string' && inline.length > 0 && !embeddedAudio.has(s.id)) {
        try {
          embeddedAudio.set(String(s.id), base64ToArrayBuffer(inline));
        } catch {
          // ignore
        }
      }
    }
  }

  return {
    project,
    embeddedAudio,
    zipFilesByName: new Map(),
  };
}

function isZipBuffer(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 4) return false;
  const view = new Uint8Array(buffer, 0, 4);
  return view[0] === 0x50 && view[1] === 0x4b && view[2] === 0x03 && view[3] === 0x04;
}

async function inflateRawBytes(compressed: Uint8Array): Promise<ArrayBuffer> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Browser does not support ZIP deflate decompression.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  void writer.write(copy).then(() => writer.close());
  return await new Response(ds.readable).arrayBuffer();
}

/**
 * Zero-dependency ZIP reader supporting STORE (0) and DEFLATE (8) entries,
 * so zipped .jbeat bundles (project.json + samples/*.wav) open seamlessly.
 */
async function extractZipEntries(buffer: ArrayBuffer): Promise<Map<string, ArrayBuffer>> {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder('utf-8');
  const entries = new Map<string, ArrayBuffer>();

  // Locate End of Central Directory (EOCD) signature 0x06054b50 from end
  const minEocd = Math.max(0, buffer.byteLength - 65557);
  let eocdOffset = -1;
  for (let i = buffer.byteLength - 22; i >= minEocd; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid zipped .jbeat archive (missing central directory).');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);

  for (let i = 0; i < totalEntries; i++) {
    if (cdOffset + 46 > buffer.byteLength || view.getUint32(cdOffset, true) !== 0x02014b50) {
      break;
    }
    const method = view.getUint16(cdOffset + 10, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localHeaderOffset = view.getUint32(cdOffset + 42, true);

    const fileName = decoder.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (fileName.endsWith('/')) continue; // directory entry
    if (localHeaderOffset + 30 > buffer.byteLength) continue;
    if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) continue;

    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buffer.byteLength) continue;

    const slice = bytes.subarray(dataStart, dataEnd);
    try {
      if (method === 0) {
        const out = new ArrayBuffer(slice.byteLength);
        new Uint8Array(out).set(slice);
        entries.set(fileName, out);
      } else if (method === 8) {
        const out = await inflateRawBytes(slice);
        entries.set(fileName, out);
      }
    } catch {
      // skip corrupt zip entry
    }
  }

  return entries;
}

/**
 * Parses any .jbeat file — plain JSON, self-contained JSON with embedded Base64 samples,
 * or zipped .jbeat archive (project.json + audio files).
 */
export async function parseJbeatFile(file: File): Promise<ParsedJbeatResult> {
  const rawBuffer = await file.arrayBuffer();
  if (rawBuffer.byteLength === 0) {
    throw new Error('The selected .jbeat file is empty.');
  }

  if (isZipBuffer(rawBuffer)) {
    const entries = await extractZipEntries(rawBuffer);
    let jsonEntryName: string | null = null;
    for (const name of entries.keys()) {
      const lower = name.toLowerCase();
      if (lower.endsWith('project.json') || lower.endsWith('.jbeat') || lower.endsWith('.json')) {
        jsonEntryName = name;
        if (lower.endsWith('project.json')) break;
      }
    }
    if (!jsonEntryName) {
      throw new Error('Zipped .jbeat archive is missing project.json.');
    }

    const jsonText = new TextDecoder('utf-8').decode(entries.get(jsonEntryName)!);
    const result = parseJbeatString(jsonText);

    for (const [entryPath, entryBuf] of entries.entries()) {
      if (entryPath === jsonEntryName) continue;
      if (!AUDIO_EXT_RE.test(entryPath)) continue;
      const normalizedPath = entryPath.replace(/\\/g, '/').replace(/^\/+/, '');
      const baseName = normalizedPath.split('/').pop() ?? normalizedPath;
      const stem = normalizeSampleLookupKey(baseName);

      // Register under exact path, filename, and normalized stem so any sampleId reference resolves
      result.embeddedAudio.set(normalizedPath, entryBuf);
      result.embeddedAudio.set(baseName, entryBuf);
      result.embeddedAudio.set(stem, entryBuf);
      result.zipFilesByName.set(stem, entryBuf);
      result.zipFilesByName.set(baseName.toLowerCase(), entryBuf);
    }

    return result;
  }

  const text = new TextDecoder('utf-8').decode(rawBuffer);
  return parseJbeatString(text);
}
