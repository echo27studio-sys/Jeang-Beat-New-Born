import {
  EffectSlot,
  Mixer,
  MixerTrack,
  faderGain,
} from '../model/types';
import { makeDriveCurve, makeSoftClipCurve } from './drumSynth';

export interface SidechainBinding {
  sourceTrack: number;
  targetGain: GainNode;
  thresholdDb: number;
  ratio: number;
  attackSec: number;
  releaseSec: number;
  targetTrackIndex: number;
  slotId: number;
}

export interface LiveEffectRefs {
  type: EffectSlot['type'];
  eq?: { low: BiquadFilterNode; mid: BiquadFilterNode; high: BiquadFilterNode };
  comp?: { node: DynamicsCompressorNode; makeup: GainNode };
  limiter?: { drive: GainNode; comp: DynamicsCompressorNode };
  softClip?: { shaper: WaveShaperNode; post: GainNode };
  delay?: { node: DelayNode; tone: BiquadFilterNode; fb: GainNode };
  sat?: { shaper: WaveShaperNode; tone: BiquadFilterNode; out: GainNode };
  filter?: { node: BiquadFilterNode };
}

export interface TrackBusNodes {
  index: number;
  input: GainNode;
  fader: GainNode;
  panner: StereoPannerNode | null;
  analyserL: AnalyserNode | null;
  analyserR: AnalyserNode | null;
  sidechainGain: GainNode;
  sendGains: Map<number, GainNode>;
  effectMixNodes: Map<number, { wet: GainNode; dry: GainNode }>;
  effectFilterNodes: Map<number, BiquadFilterNode>;
  effectLiveRefs: Map<number, LiveEffectRefs>;
}

export interface MixerGraphHandle {
  tracks: Map<number, TrackBusNodes>;
  sidechains: SidechainBinding[];
  dispose: () => void;
  updateLiveParams: (mixer: Mixer, tempo: number) => void;
  triggerSidechainDuck: (sourceTrack: number, time: number, intensity?: number) => void;
  getStereoLevels: (trackIndex: number) => { left: number; right: number };
  getSidechainReduction: (trackIndex: number) => number;
}

function safeNum(value: unknown, fallback: number, min?: number, max?: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  let out = n;
  if (min !== undefined && out < min) out = min;
  if (max !== undefined && out > max) out = max;
  return out;
}

/**
 * Computes a structural signature of the mixer audio routing graph.
 * When this signature is unchanged, we can smoothly patch faders, pan, EQ, sends, and FX params
 * in place with ZERO audio dropouts or reverb/delay cutoffs!
 */
export function mixerTopologySignature(mixer: Mixer): string {
  if (!mixer || !Array.isArray(mixer.tracks)) return '';
  return mixer.tracks
    .map((t) => {
      const effects = Array.isArray(t.effects) ? t.effects : [];
      const sends = Array.isArray(t.sends) ? t.sends : [];
      const fxSig = effects
        .filter((e) => e && e.enabled)
        .map((e) => {
          const params = Array.isArray(e.params) ? e.params : [];
          // Reverb impulse buffers or sidechain source routing require graph rebuild on change
          const extra =
            e.type === 'REVERB'
              ? `${safeNum(params[0], 1.8, 0.2, 5).toFixed(1)}_${Math.round(safeNum(params[1], 6500, 500, 16000) / 500)}`
              : e.type === 'COMPRESSOR'
                ? `${Math.round(safeNum(params[5], 0, 0, 24))}`
                : '';
          return `${e.id}:${e.type}:${extra}`;
        })
        .join(',');
      const sendSig = sends
        .filter((s) => s && safeNum(s.level, 0) > 0.001 && s.target !== t.index && s.target !== 0)
        .map((s) => s.target)
        .sort((a, b) => a - b)
        .join(',');
      return `${t.index}|${t.toMaster !== false ? 1 : 0}|${fxSig}|${sendSig}`;
    })
    .join(';');
}

const reverbImpulseCache = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>();
const lastAudioParamTargets = new WeakMap<AudioParam, number>();
const lastWaveShaperCurves = new WeakMap<WaveShaperNode, string>();

export function setTargetIfChanged(
  param: AudioParam,
  value: number,
  time: number,
  smoothing: number
): void {
  const previous = lastAudioParamTargets.get(param);
  if (previous !== undefined && Math.abs(previous - value) < 1e-7) return;
  lastAudioParamTargets.set(param, value);
  param.setTargetAtTime(value, time, smoothing);
}

function setCurveIfChanged(
  shaper: WaveShaperNode,
  signature: string,
  createCurve: () => Float32Array<ArrayBuffer>
): void {
  if (lastWaveShaperCurves.get(shaper) === signature) return;
  shaper.curve = createCurve();
  lastWaveShaperCurves.set(shaper, signature);
}

function getReverbImpulse(ctx: BaseAudioContext, decaySec: number, dampingHz: number): AudioBuffer {
  let ctxMap = reverbImpulseCache.get(ctx);
  if (!ctxMap) {
    ctxMap = new Map();
    reverbImpulseCache.set(ctx, ctxMap);
  }
  const safeDecay = safeNum(decaySec, 1.8, 0.2, 5.0);
  const safeDamp = safeNum(dampingHz, 6500, 500, 16000);
  const key = `${safeDecay.toFixed(1)}_${Math.round(safeDamp / 500)}`;
  const cached = ctxMap.get(key);
  if (cached) return cached;

  const rate = ctx.sampleRate;
  const length = Math.max(Math.floor(rate * 0.2), Math.floor(rate * safeDecay));
  const buffer = ctx.createBuffer(2, length, rate);
  const dampAlpha = Math.max(0.05, Math.min(0.95, safeDamp / 16000));

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < length; i++) {
      const env = Math.pow(1 - i / length, 2.3);
      const white = Math.random() * 2 - 1;
      lp = lp + dampAlpha * (white - lp);
      data[i] = lp * env;
    }
  }
  ctxMap.set(key, buffer);
  return buffer;
}

/**
 * Pure analytical 3-Band EQ magnitude response in dB at frequency `freqHz`.
 * Used by the live EQ Curve editor canvas in Mixer.tsx.
 */
export function computeEqMagnitudeDb(freqHz: number, params: number[]): number {
  const lowF = params[0] ?? 100;
  const lowG = params[1] ?? 0;
  const midF = params[2] ?? 1200;
  const midG = params[3] ?? 0;
  const midQ = Math.max(0.3, params[4] ?? 1.2);
  const highF = params[5] ?? 8000;
  const highG = params[6] ?? 0;

  // Smooth shelf + bell approximations matching Web Audio Biquad curves
  const lowRatio = Math.log2(freqHz / Math.max(20, lowF));
  const lowContrib = lowG / (1 + Math.exp(lowRatio * 2.4));

  const highRatio = Math.log2(freqHz / Math.max(200, highF));
  const highContrib = highG / (1 + Math.exp(-highRatio * 2.4));

  const midDist = Math.log2(freqHz / Math.max(40, midF)) * midQ * 1.65;
  const midContrib = midG * Math.exp(-(midDist * midDist));

  return lowContrib + midContrib + highContrib;
}

export function buildMixerGraph(
  ctx: BaseAudioContext,
  mixer: Mixer,
  tempo: number,
  enableMeters = true
): MixerGraphHandle {
  const createdNodes: AudioNode[] = [];
  const trackMap = new Map<number, TrackBusNodes>();
  const sidechains: SidechainBinding[] = [];
  const duckActivity = new Map<number, { time: number; amount: number; release: number }>();

  const safeTracks = Array.isArray(mixer?.tracks) ? mixer.tracks : [];
  const safeTempo = safeNum(tempo, 140, 10, 999);
  const anySolo = safeTracks.some((t) => (!t.index ? false : Boolean(t.solo)));

  // Pass 1: Create every track bus + its FX chain
  for (const track of safeTracks) {
    const input = ctx.createGain();
    const sidechainGain = ctx.createGain();
    sidechainGain.gain.value = 1;
    const fader = ctx.createGain();

    const isAudible =
      track.index === 0
        ? !track.muted
        : !track.muted && (!anySolo || track.solo);
    fader.gain.value = isAudible ? faderGain(safeNum(track.volume, 0.8, 0, 1.25)) : 0;

    const panner =
      typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
    if (panner) {
      panner.pan.value = safeNum(track.pan, 0, -1, 1);
    }

    const effectMixNodes = new Map<number, { wet: GainNode; dry: GainNode }>();
    const effectFilterNodes = new Map<number, BiquadFilterNode>();
    const effectLiveRefs = new Map<number, LiveEffectRefs>();
    const sendGains = new Map<number, GainNode>();

    createdNodes.push(input, sidechainGain, fader);
    if (panner) createdNodes.push(panner);

    let cursor: AudioNode = input;

    // Chain enabled effects (isolated per slot so one bad effect never silences the bus)
    const effects = Array.isArray(track.effects) ? track.effects : [];
    for (const slot of effects) {
      if (!slot || !slot.enabled) continue;
      cursor = connectEffectSlot(
        ctx,
        cursor,
        slot,
        track,
        safeTempo,
        sidechainGain,
        sidechains,
        effectMixNodes,
        effectFilterNodes,
        effectLiveRefs,
        createdNodes
      );
    }

    cursor.connect(sidechainGain);
    sidechainGain.connect(fader);

    let postFader: AudioNode = fader;
    if (panner) {
      fader.connect(panner);
      postFader = panner;
    }

    let analyserL: AnalyserNode | null = null;
    let analyserR: AnalyserNode | null = null;
    if (enableMeters && typeof ctx.createAnalyser === 'function' && typeof ctx.createChannelSplitter === 'function') {
      const splitter = ctx.createChannelSplitter(2);
      analyserL = ctx.createAnalyser();
      analyserR = ctx.createAnalyser();
      analyserL.fftSize = 256;
      analyserR.fftSize = 256;
      analyserL.smoothingTimeConstant = 0.7;
      analyserR.smoothingTimeConstant = 0.7;
      postFader.connect(splitter);
      splitter.connect(analyserL, 0);
      splitter.connect(analyserR, 1);
      createdNodes.push(splitter, analyserL, analyserR);
    }

    trackMap.set(track.index, {
      index: track.index,
      input,
      fader,
      panner,
      analyserL,
      analyserR,
      sidechainGain,
      sendGains,
      effectMixNodes,
      effectFilterNodes,
      effectLiveRefs,
    });
  }

  // Pass 2: Connect Inserts -> Master and Inter-track Sends
  const masterBus = trackMap.get(0);
  if (masterBus) {
    const masterOut = masterBus.panner ?? masterBus.fader;
    masterOut.connect(ctx.destination);
  }

  for (const track of safeTracks) {
    if (track.index === 0) continue;
    const bus = trackMap.get(track.index);
    if (!bus) continue;
    const post = bus.panner ?? bus.fader;

    if (track.toMaster !== false) {
      if (masterBus) {
        post.connect(masterBus.input);
      } else {
        post.connect(ctx.destination);
      }
    }

    const sends = Array.isArray(track.sends) ? track.sends : [];
    for (const send of sends) {
      const level = safeNum(send?.level, 0, 0, 1);
      if (level <= 0.001 || send.target === track.index || send.target === 0) continue;
      const targetBus = trackMap.get(send.target);
      if (!targetBus) continue;
      const sendGain = ctx.createGain();
      sendGain.gain.value = level;
      post.connect(sendGain);
      sendGain.connect(targetBus.input);
      bus.sendGains.set(send.target, sendGain);
      createdNodes.push(sendGain);
    }
  }

  const meterBuf = new Float32Array(256);

  return {
    tracks: trackMap,
    sidechains,
    dispose: () => {
      createdNodes.forEach((n) => {
        try {
          n.disconnect();
        } catch {
          // ignore
        }
      });
    },
    updateLiveParams: (nextMixer: Mixer, nextTempo: number) => {
      if (!nextMixer || !Array.isArray(nextMixer.tracks)) return;
      const now = ctx.currentTime;
      const clampedTempo = safeNum(nextTempo, 140, 10, 999);
      const nextAnySolo = nextMixer.tracks.some((t) => (t.index === 0 ? false : Boolean(t.solo)));

      for (const track of nextMixer.tracks) {
        const bus = trackMap.get(track.index);
        if (!bus) continue;

        const isAudible =
          track.index === 0
            ? !track.muted
            : !track.muted && (!nextAnySolo || track.solo);
        setTargetIfChanged(
          bus.fader.gain,
          isAudible ? faderGain(safeNum(track.volume, 0.8, 0, 1.25)) : 0,
          now,
          0.012
        );
        if (bus.panner) {
          setTargetIfChanged(bus.panner.pan, safeNum(track.pan, 0, -1, 1), now, 0.012);
        }

        const sends = Array.isArray(track.sends) ? track.sends : [];
        for (const send of sends) {
          const sg = bus.sendGains.get(send.target);
          if (sg) {
            setTargetIfChanged(sg.gain, safeNum(send.level, 0, 0, 1), now, 0.015);
          }
        }

        const effects = Array.isArray(track.effects) ? track.effects : [];
        for (const slot of effects) {
          if (!slot || !slot.enabled) continue;
          const mixPair = bus.effectMixNodes.get(slot.id);
          if (mixPair) {
            const mix = safeNum(slot.mix, 1, 0, 1);
            setTargetIfChanged(mixPair.dry.gain, 1 - mix, now, 0.012);
            setTargetIfChanged(mixPair.wet.gain, mix, now, 0.012);
          }

          const ref = bus.effectLiveRefs.get(slot.id);
          if (!ref) continue;
          const p = Array.isArray(slot.params) ? slot.params : [];

          try {
            if (ref.eq) {
              setTargetIfChanged(ref.eq.low.frequency, safeNum(p[0], 100, 20, 20000), now, 0.015);
              setTargetIfChanged(ref.eq.low.gain, safeNum(p[1], 0, -24, 24), now, 0.015);
              setTargetIfChanged(ref.eq.mid.frequency, safeNum(p[2], 1200, 20, 20000), now, 0.015);
              setTargetIfChanged(ref.eq.mid.gain, safeNum(p[3], 0, -24, 24), now, 0.015);
              setTargetIfChanged(ref.eq.mid.Q, safeNum(p[4], 1.2, 0.3, 18), now, 0.015);
              setTargetIfChanged(ref.eq.high.frequency, safeNum(p[5], 8000, 20, 20000), now, 0.015);
              setTargetIfChanged(ref.eq.high.gain, safeNum(p[6], 0, -24, 24), now, 0.015);
            } else if (ref.comp) {
              setTargetIfChanged(ref.comp.node.threshold, safeNum(p[0], -18, -60, 0), now, 0.015);
              setTargetIfChanged(ref.comp.node.ratio, safeNum(p[1], 4, 1, 20), now, 0.015);
              setTargetIfChanged(ref.comp.node.attack, safeNum(p[2], 10, 1, 500) / 1000, now, 0.015);
              setTargetIfChanged(ref.comp.node.release, safeNum(p[3], 120, 20, 1000) / 1000, now, 0.015);
              setTargetIfChanged(ref.comp.makeup.gain, Math.pow(10, safeNum(p[4], 2, -12, 24) / 20), now, 0.015);
              for (const sc of sidechains) {
                if (sc.slotId === slot.id) {
                  sc.thresholdDb = safeNum(p[0], -24, -60, 0);
                  sc.ratio = safeNum(p[1], 6, 1, 20);
                  sc.attackSec = safeNum(p[2], 2, 2, 500) / 1000;
                  sc.releaseSec = safeNum(p[3], 110, 30, 1000) / 1000;
                }
              }
            } else if (ref.limiter) {
              setTargetIfChanged(ref.limiter.comp.threshold, safeNum(p[0], -0.5, -18, 0), now, 0.015);
              setTargetIfChanged(ref.limiter.drive.gain, Math.pow(10, safeNum(p[1], 1.5, -6, 18) / 20), now, 0.015);
              setTargetIfChanged(ref.limiter.comp.release, safeNum(p[2], 80, 20, 1000) / 1000, now, 0.015);
            } else if (ref.softClip) {
              const threshold = safeNum(p[0], 0.72, 0.2, 0.98);
              const blend = safeNum(p[1], 0.45, 0, 1);
              setCurveIfChanged(ref.softClip.shaper, `${threshold}:${blend}`, () =>
                makeSoftClipCurve(threshold, blend)
              );
              setTargetIfChanged(ref.softClip.post.gain, Math.pow(10, safeNum(p[2], 1.5, -12, 12) / 20), now, 0.015);
            } else if (ref.delay) {
              const steps = Math.round(safeNum(p[0], 3, 1, 8));
              const stepSec = 60 / clampedTempo / 4;
              setTargetIfChanged(ref.delay.node.delayTime, Math.min(1.8, Math.max(0.01, steps * stepSec)), now, 0.02);
              setTargetIfChanged(ref.delay.fb.gain, safeNum(p[1], 0.42, 0, 0.85), now, 0.015);
              setTargetIfChanged(ref.delay.tone.frequency, safeNum(p[2], 4200, 200, 18000), now, 0.015);
            } else if (ref.sat) {
              const drive = safeNum(p[0], 0.35, 0, 1);
              setCurveIfChanged(ref.sat.shaper, String(drive), () => makeDriveCurve(drive));
              setTargetIfChanged(ref.sat.tone.frequency, safeNum(p[1], 8000, 400, 18000), now, 0.015);
              setTargetIfChanged(ref.sat.out.gain, Math.pow(10, safeNum(p[2], 0, -18, 12) / 20), now, 0.015);
            } else if (ref.filter) {
              const modeIdx = Math.round(safeNum(p[0], 0, 0, 2));
              const filterType = modeIdx === 1 ? 'highpass' : modeIdx === 2 ? 'bandpass' : 'lowpass';
              if (ref.filter.node.type !== filterType) ref.filter.node.type = filterType;
              setTargetIfChanged(ref.filter.node.frequency, safeNum(p[1], 3200, 60, 18000), now, 0.015);
              setTargetIfChanged(ref.filter.node.Q, safeNum(p[2], 2, 0.5, 16), now, 0.015);
            }
          } catch {
            // Isolate bad live param patch
          }
        }
      }
    },
    triggerSidechainDuck: (sourceTrack: number, time: number, intensity = 1) => {
      for (const sc of sidechains) {
        if (sc.sourceTrack !== sourceTrack) continue;
        // Convert threshold (-48..0) & ratio (1..20) into musical duck depth
        const depthNorm = Math.min(
          0.92,
          Math.max(0.15, ((-sc.thresholdDb) / 48) * (1 - 1 / Math.max(1.5, sc.ratio)) * intensity)
        );
        const minGain = Math.max(0.08, 1 - depthNorm);
        const g = sc.targetGain.gain;
        try {
          g.cancelScheduledValues(time);
          g.setValueAtTime(1, time);
          g.linearRampToValueAtTime(minGain, time + sc.attackSec);
          g.exponentialRampToValueAtTime(1, time + sc.attackSec + sc.releaseSec);
          duckActivity.set(sc.targetTrackIndex, {
            time,
            amount: depthNorm,
            release: sc.attackSec + sc.releaseSec,
          });
        } catch {
          // ignore
        }
      }
    },
    getStereoLevels: (trackIndex: number) => {
      const bus = trackMap.get(trackIndex);
      if (!bus || !bus.analyserL || !bus.analyserR) return { left: 0, right: 0 };
      const calc = (an: AnalyserNode) => {
        an.getFloatTimeDomainData(meterBuf);
        let peak = 0;
        for (let i = 0; i < meterBuf.length; i++) {
          const v = Math.abs(meterBuf[i]);
          if (v > peak) peak = v;
        }
        return Math.min(1.15, peak);
      };
      return { left: calc(bus.analyserL), right: calc(bus.analyserR) };
    },
    getSidechainReduction: (trackIndex: number) => {
      const info = duckActivity.get(trackIndex);
      if (!info) return 0;
      const elapsed = ctx.currentTime - info.time;
      if (elapsed < 0 || elapsed > info.release) return 0;
      return info.amount * (1 - elapsed / info.release);
    },
  };
}

function connectEffectSlot(
  ctx: BaseAudioContext,
  input: AudioNode,
  slot: EffectSlot,
  track: MixerTrack,
  tempo: number,
  sidechainGain: GainNode,
  sidechains: SidechainBinding[],
  mixMap: Map<number, { wet: GainNode; dry: GainNode }>,
  filterMap: Map<number, BiquadFilterNode>,
  liveRefs: Map<number, LiveEffectRefs>,
  created: AudioNode[]
): AudioNode {
  const dry = ctx.createGain();
  const wet = ctx.createGain();
  const out = ctx.createGain();

  const mix = safeNum(slot.mix, 1, 0, 1);
  dry.gain.value = 1 - mix;
  wet.gain.value = mix;

  input.connect(dry);
  dry.connect(out);
  wet.connect(out);

  mixMap.set(slot.id, { wet, dry });
  created.push(dry, wet, out);

  const p = Array.isArray(slot.params) ? slot.params : [];

  try {
    switch (slot.type) {
      case 'EQ': {
        const low = ctx.createBiquadFilter();
        low.type = 'lowshelf';
        low.frequency.value = safeNum(p[0], 100, 20, 20000);
        low.gain.value = safeNum(p[1], 0, -24, 24);

        const mid = ctx.createBiquadFilter();
        mid.type = 'peaking';
        mid.frequency.value = safeNum(p[2], 1200, 20, 20000);
        mid.gain.value = safeNum(p[3], 0, -24, 24);
        mid.Q.value = safeNum(p[4], 1.2, 0.3, 18);

        const high = ctx.createBiquadFilter();
        high.type = 'highshelf';
        high.frequency.value = safeNum(p[5], 8000, 20, 20000);
        high.gain.value = safeNum(p[6], 0, -24, 24);

        input.connect(low);
        low.connect(mid);
        mid.connect(high);
        high.connect(wet);
        liveRefs.set(slot.id, { type: 'EQ', eq: { low, mid, high } });
        created.push(low, mid, high);
        break;
      }

      case 'COMPRESSOR': {
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = safeNum(p[0], -18, -60, 0);
        comp.ratio.value = safeNum(p[1], 4, 1, 20);
        comp.attack.value = safeNum(p[2], 10, 1, 500) / 1000;
        comp.release.value = safeNum(p[3], 120, 20, 1000) / 1000;

        const makeup = ctx.createGain();
        makeup.gain.value = Math.pow(10, safeNum(p[4], 2, -12, 24) / 20);

        const sidechainSrc = Math.round(safeNum(p[5], 0, 0, 24));
        if (sidechainSrc > 0 && sidechainSrc !== track.index) {
          sidechains.push({
            sourceTrack: sidechainSrc,
            targetGain: sidechainGain,
            thresholdDb: safeNum(p[0], -24, -60, 0),
            ratio: safeNum(p[1], 6, 1, 20),
            attackSec: safeNum(p[2], 2, 2, 500) / 1000,
            releaseSec: safeNum(p[3], 110, 30, 1000) / 1000,
            targetTrackIndex: track.index,
            slotId: slot.id,
          });
        }

        input.connect(comp);
        comp.connect(makeup);
        makeup.connect(wet);
        liveRefs.set(slot.id, { type: 'COMPRESSOR', comp: { node: comp, makeup } });
        created.push(comp, makeup);
        break;
      }

      case 'LIMITER': {
        const driveGain = ctx.createGain();
        driveGain.gain.value = Math.pow(10, safeNum(p[1], 1.5, -6, 18) / 20);

        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = safeNum(p[0], -0.5, -18, 0);
        comp.knee.value = 1;
        comp.ratio.value = 20;
        comp.attack.value = 0.001;
        comp.release.value = safeNum(p[2], 80, 20, 1000) / 1000;

        input.connect(driveGain);
        driveGain.connect(comp);
        comp.connect(wet);
        liveRefs.set(slot.id, { type: 'LIMITER', limiter: { drive: driveGain, comp } });
        created.push(driveGain, comp);
        break;
      }

      case 'SOFT_CLIPPER': {
        const shaper = ctx.createWaveShaper();
        shaper.curve = makeSoftClipCurve(safeNum(p[0], 0.72, 0.2, 0.98), safeNum(p[1], 0.45, 0, 1));
        shaper.oversample = '4x';

        const post = ctx.createGain();
        post.gain.value = Math.pow(10, safeNum(p[2], 1.5, -12, 12) / 20);

        input.connect(shaper);
        shaper.connect(post);
        post.connect(wet);
        liveRefs.set(slot.id, { type: 'SOFT_CLIPPER', softClip: { shaper, post } });
        created.push(shaper, post);
        break;
      }

      case 'REVERB': {
        const preDelay = ctx.createDelay(0.2);
        preDelay.delayTime.value = safeNum(p[2], 15, 0, 100) / 1000;
        const conv = ctx.createConvolver();
        conv.buffer = getReverbImpulse(ctx, safeNum(p[0], 1.8, 0.2, 5), safeNum(p[1], 6500, 500, 16000));

        input.connect(preDelay);
        preDelay.connect(conv);
        conv.connect(wet);
        created.push(preDelay, conv);
        break;
      }

      case 'DELAY': {
        const steps = Math.round(safeNum(p[0], 3, 1, 8));
        const stepSec = 60 / safeNum(tempo, 140, 10, 999) / 4;
        const delayTime = Math.min(1.8, Math.max(0.01, steps * stepSec));

        const delayNode = ctx.createDelay(2.0);
        delayNode.delayTime.value = delayTime;

        const tone = ctx.createBiquadFilter();
        tone.type = 'lowpass';
        tone.frequency.value = safeNum(p[2], 4200, 200, 18000);

        const fb = ctx.createGain();
        fb.gain.value = safeNum(p[1], 0.42, 0, 0.85);

        input.connect(delayNode);
        delayNode.connect(tone);
        tone.connect(fb);
        fb.connect(delayNode);
        tone.connect(wet);
        liveRefs.set(slot.id, { type: 'DELAY', delay: { node: delayNode, tone, fb } });
        created.push(delayNode, tone, fb);
        break;
      }

      case 'SATURATOR': {
        const shaper = ctx.createWaveShaper();
        shaper.curve = makeDriveCurve(safeNum(p[0], 0.35, 0, 1));
        shaper.oversample = '2x';

        const tone = ctx.createBiquadFilter();
        tone.type = 'lowpass';
        tone.frequency.value = safeNum(p[1], 8000, 400, 18000);

        const outGain = ctx.createGain();
        outGain.gain.value = Math.pow(10, safeNum(p[2], 0, -18, 12) / 20);

        input.connect(shaper);
        shaper.connect(tone);
        tone.connect(outGain);
        outGain.connect(wet);
        liveRefs.set(slot.id, { type: 'SATURATOR', sat: { shaper, tone, out: outGain } });
        created.push(shaper, tone, outGain);
        break;
      }

      case 'FILTER': {
        const filt = ctx.createBiquadFilter();
        const modeIdx = Math.round(safeNum(p[0], 0, 0, 2));
        filt.type = modeIdx === 1 ? 'highpass' : modeIdx === 2 ? 'bandpass' : 'lowpass';
        filt.frequency.value = safeNum(p[1], 3200, 60, 18000);
        filt.Q.value = safeNum(p[2], 2, 0.5, 16);
        filterMap.set(slot.id, filt);
        liveRefs.set(slot.id, { type: 'FILTER', filter: { node: filt } });

        input.connect(filt);
        filt.connect(wet);
        created.push(filt);
        break;
      }

      default:
        // Never mute the signal chain if an unrecognized effect type appears in an imported project
        input.connect(wet);
        break;
    }
  } catch {
    input.connect(wet);
  }

  return out;
}
