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

/**
 * Computes a structural signature of the mixer audio routing graph.
 * When this signature is unchanged, we can smoothly patch faders, pan, EQ, sends, and FX params
 * in place with ZERO audio dropouts or reverb/delay cutoffs!
 */
export function mixerTopologySignature(mixer: Mixer): string {
  return mixer.tracks
    .map((t) => {
      const fxSig = t.effects
        .filter((e) => e.enabled)
        .map((e) => {
          // Reverb impulse buffers or sidechain source routing require graph rebuild on change
          const extra =
            e.type === 'REVERB'
              ? `${(e.params[0] ?? 1.8).toFixed(1)}_${Math.round((e.params[1] ?? 6500) / 500)}`
              : e.type === 'COMPRESSOR'
                ? `${Math.round(e.params[5] ?? 0)}`
                : '';
          return `${e.id}:${e.type}:${extra}`;
        })
        .join(',');
      const sendSig = t.sends
        .filter((s) => s.level > 0.001 && s.target !== t.index && s.target !== 0)
        .map((s) => s.target)
        .sort((a, b) => a - b)
        .join(',');
      return `${t.index}|${t.toMaster ? 1 : 0}|${fxSig}|${sendSig}`;
    })
    .join(';');
}

const reverbImpulseCache = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>();

function getReverbImpulse(ctx: BaseAudioContext, decaySec: number, dampingHz: number): AudioBuffer {
  let ctxMap = reverbImpulseCache.get(ctx);
  if (!ctxMap) {
    ctxMap = new Map();
    reverbImpulseCache.set(ctx, ctxMap);
  }
  const key = `${decaySec.toFixed(1)}_${Math.round(dampingHz / 500)}`;
  const cached = ctxMap.get(key);
  if (cached) return cached;

  const rate = ctx.sampleRate;
  const length = Math.max(rate * 0.2, Math.floor(rate * Math.min(5.0, decaySec)));
  const buffer = ctx.createBuffer(2, length, rate);
  const dampAlpha = Math.max(0.05, Math.min(0.95, dampingHz / 16000));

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

  const anySolo = mixer.tracks.some((t) => !t.index ? false : t.solo);

  // Pass 1: Create every track bus + its FX chain
  for (const track of mixer.tracks) {
    const input = ctx.createGain();
    const sidechainGain = ctx.createGain();
    sidechainGain.gain.value = 1;
    const fader = ctx.createGain();

    const isAudible =
      track.index === 0
        ? !track.muted
        : !track.muted && (!anySolo || track.solo);
    fader.gain.value = isAudible ? faderGain(track.volume) : 0;

    const panner =
      typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
    if (panner) {
      panner.pan.value = Math.max(-1, Math.min(1, track.pan));
    }

    const effectMixNodes = new Map<number, { wet: GainNode; dry: GainNode }>();
    const effectFilterNodes = new Map<number, BiquadFilterNode>();
    const effectLiveRefs = new Map<number, LiveEffectRefs>();
    const sendGains = new Map<number, GainNode>();

    createdNodes.push(input, sidechainGain, fader);
    if (panner) createdNodes.push(panner);

    let cursor: AudioNode = input;

    // Chain enabled effects
    for (const slot of track.effects) {
      if (!slot.enabled) continue;
      cursor = connectEffectSlot(
        ctx,
        cursor,
        slot,
        track,
        tempo,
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

  for (const track of mixer.tracks) {
    if (track.index === 0) continue;
    const bus = trackMap.get(track.index);
    if (!bus) continue;
    const post = bus.panner ?? bus.fader;

    if (track.toMaster && masterBus) {
      post.connect(masterBus.input);
    }

    for (const send of track.sends) {
      if (send.level <= 0.001 || send.target === track.index || send.target === 0) continue;
      const targetBus = trackMap.get(send.target);
      if (!targetBus) continue;
      const sendGain = ctx.createGain();
      sendGain.gain.value = send.level;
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
      const now = ctx.currentTime;
      const nextAnySolo = nextMixer.tracks.some((t) => (t.index === 0 ? false : t.solo));

      for (const track of nextMixer.tracks) {
        const bus = trackMap.get(track.index);
        if (!bus) continue;

        const isAudible =
          track.index === 0
            ? !track.muted
            : !track.muted && (!nextAnySolo || track.solo);
        bus.fader.gain.setTargetAtTime(isAudible ? faderGain(track.volume) : 0, now, 0.012);
        if (bus.panner) {
          bus.panner.pan.setTargetAtTime(Math.max(-1, Math.min(1, track.pan)), now, 0.012);
        }

        for (const send of track.sends) {
          const sg = bus.sendGains.get(send.target);
          if (sg) {
            sg.gain.setTargetAtTime(Math.max(0, Math.min(1, send.level)), now, 0.015);
          }
        }

        for (const slot of track.effects) {
          if (!slot.enabled) continue;
          const mixPair = bus.effectMixNodes.get(slot.id);
          if (mixPair) {
            const mix = Math.max(0, Math.min(1, slot.mix));
            mixPair.dry.gain.setTargetAtTime(1 - mix, now, 0.012);
            mixPair.wet.gain.setTargetAtTime(mix, now, 0.012);
          }

          const ref = bus.effectLiveRefs.get(slot.id);
          if (!ref) continue;
          const p = slot.params;

          if (ref.eq) {
            ref.eq.low.frequency.setTargetAtTime(p[0] ?? 100, now, 0.015);
            ref.eq.low.gain.setTargetAtTime(p[1] ?? 0, now, 0.015);
            ref.eq.mid.frequency.setTargetAtTime(p[2] ?? 1200, now, 0.015);
            ref.eq.mid.gain.setTargetAtTime(p[3] ?? 0, now, 0.015);
            ref.eq.mid.Q.setTargetAtTime(Math.max(0.3, p[4] ?? 1.2), now, 0.015);
            ref.eq.high.frequency.setTargetAtTime(p[5] ?? 8000, now, 0.015);
            ref.eq.high.gain.setTargetAtTime(p[6] ?? 0, now, 0.015);
          } else if (ref.comp) {
            ref.comp.node.threshold.setTargetAtTime(Math.max(-60, Math.min(0, p[0] ?? -18)), now, 0.015);
            ref.comp.node.ratio.setTargetAtTime(Math.max(1, Math.min(20, p[1] ?? 4)), now, 0.015);
            ref.comp.node.attack.setTargetAtTime(Math.max(0.001, (p[2] ?? 10) / 1000), now, 0.015);
            ref.comp.node.release.setTargetAtTime(Math.max(0.02, (p[3] ?? 120) / 1000), now, 0.015);
            ref.comp.makeup.gain.setTargetAtTime(Math.pow(10, (p[4] ?? 2) / 20), now, 0.015);
            for (const sc of sidechains) {
              if (sc.slotId === slot.id) {
                sc.thresholdDb = p[0] ?? -24;
                sc.ratio = p[1] ?? 6;
                sc.attackSec = Math.max(0.002, (p[2] ?? 2) / 1000);
                sc.releaseSec = Math.max(0.03, (p[3] ?? 110) / 1000);
              }
            }
          } else if (ref.limiter) {
            ref.limiter.comp.threshold.setTargetAtTime(Math.max(-18, Math.min(0, p[0] ?? -0.5)), now, 0.015);
            ref.limiter.drive.gain.setTargetAtTime(Math.pow(10, (p[1] ?? 1.5) / 20), now, 0.015);
            ref.limiter.comp.release.setTargetAtTime(Math.max(0.02, (p[2] ?? 80) / 1000), now, 0.015);
          } else if (ref.softClip) {
            ref.softClip.shaper.curve = makeSoftClipCurve(p[0] ?? 0.72, p[1] ?? 0.45);
            ref.softClip.post.gain.setTargetAtTime(Math.pow(10, (p[2] ?? 1.5) / 20), now, 0.015);
          } else if (ref.delay) {
            const steps = Math.max(1, Math.min(8, Math.round(p[0] ?? 3)));
            const stepSec = 60 / Math.max(10, nextTempo) / 4;
            ref.delay.node.delayTime.setTargetAtTime(Math.min(1.8, steps * stepSec), now, 0.02);
            ref.delay.fb.gain.setTargetAtTime(Math.max(0, Math.min(0.85, p[1] ?? 0.42)), now, 0.015);
            ref.delay.tone.frequency.setTargetAtTime(p[2] ?? 4200, now, 0.015);
          } else if (ref.sat) {
            ref.sat.shaper.curve = makeDriveCurve(p[0] ?? 0.35);
            ref.sat.tone.frequency.setTargetAtTime(p[1] ?? 8000, now, 0.015);
            ref.sat.out.gain.setTargetAtTime(Math.pow(10, (p[2] ?? 0) / 20), now, 0.015);
          } else if (ref.filter) {
            const modeIdx = Math.round(p[0] ?? 0);
            ref.filter.node.type = modeIdx === 1 ? 'highpass' : modeIdx === 2 ? 'bandpass' : 'lowpass';
            ref.filter.node.frequency.setTargetAtTime(Math.max(60, Math.min(18000, p[1] ?? 3200)), now, 0.015);
            ref.filter.node.Q.setTargetAtTime(Math.max(0.5, Math.min(16, p[2] ?? 2)), now, 0.015);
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

  const mix = Math.max(0, Math.min(1, slot.mix));
  dry.gain.value = 1 - mix;
  wet.gain.value = mix;

  input.connect(dry);
  dry.connect(out);
  wet.connect(out);

  mixMap.set(slot.id, { wet, dry });
  created.push(dry, wet, out);

  const p = slot.params;

  switch (slot.type) {
    case 'EQ': {
      const low = ctx.createBiquadFilter();
      low.type = 'lowshelf';
      low.frequency.value = p[0] ?? 100;
      low.gain.value = p[1] ?? 0;

      const mid = ctx.createBiquadFilter();
      mid.type = 'peaking';
      mid.frequency.value = p[2] ?? 1200;
      mid.gain.value = p[3] ?? 0;
      mid.Q.value = Math.max(0.3, p[4] ?? 1.2);

      const high = ctx.createBiquadFilter();
      high.type = 'highshelf';
      high.frequency.value = p[5] ?? 8000;
      high.gain.value = p[6] ?? 0;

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
      comp.threshold.value = Math.max(-60, Math.min(0, p[0] ?? -18));
      comp.ratio.value = Math.max(1, Math.min(20, p[1] ?? 4));
      comp.attack.value = Math.max(0.001, (p[2] ?? 10) / 1000);
      comp.release.value = Math.max(0.02, (p[3] ?? 120) / 1000);

      const makeup = ctx.createGain();
      makeup.gain.value = Math.pow(10, (p[4] ?? 2) / 20);

      const sidechainSrc = Math.round(p[5] ?? 0);
      if (sidechainSrc > 0 && sidechainSrc !== track.index) {
        sidechains.push({
          sourceTrack: sidechainSrc,
          targetGain: sidechainGain,
          thresholdDb: p[0] ?? -24,
          ratio: p[1] ?? 6,
          attackSec: Math.max(0.002, (p[2] ?? 2) / 1000),
          releaseSec: Math.max(0.03, (p[3] ?? 110) / 1000),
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
      driveGain.gain.value = Math.pow(10, (p[1] ?? 1.5) / 20);

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = Math.max(-18, Math.min(0, p[0] ?? -0.5));
      comp.knee.value = 1;
      comp.ratio.value = 20;
      comp.attack.value = 0.001;
      comp.release.value = Math.max(0.02, (p[2] ?? 80) / 1000);

      input.connect(driveGain);
      driveGain.connect(comp);
      comp.connect(wet);
      liveRefs.set(slot.id, { type: 'LIMITER', limiter: { drive: driveGain, comp } });
      created.push(driveGain, comp);
      break;
    }

    case 'SOFT_CLIPPER': {
      const shaper = ctx.createWaveShaper();
      shaper.curve = makeSoftClipCurve(p[0] ?? 0.72, p[1] ?? 0.45);
      shaper.oversample = '4x';

      const post = ctx.createGain();
      post.gain.value = Math.pow(10, (p[2] ?? 1.5) / 20);

      input.connect(shaper);
      shaper.connect(post);
      post.connect(wet);
      liveRefs.set(slot.id, { type: 'SOFT_CLIPPER', softClip: { shaper, post } });
      created.push(shaper, post);
      break;
    }

    case 'REVERB': {
      const preDelay = ctx.createDelay(0.2);
      preDelay.delayTime.value = Math.max(0, Math.min(0.1, (p[2] ?? 15) / 1000));
      const conv = ctx.createConvolver();
      conv.buffer = getReverbImpulse(ctx, p[0] ?? 1.8, p[1] ?? 6500);

      input.connect(preDelay);
      preDelay.connect(conv);
      conv.connect(wet);
      created.push(preDelay, conv);
      break;
    }

    case 'DELAY': {
      const steps = Math.max(1, Math.min(8, Math.round(p[0] ?? 3)));
      const stepSec = 60 / Math.max(10, tempo) / 4;
      const delayTime = Math.min(1.8, steps * stepSec);

      const delayNode = ctx.createDelay(2.0);
      delayNode.delayTime.value = delayTime;

      const tone = ctx.createBiquadFilter();
      tone.type = 'lowpass';
      tone.frequency.value = p[2] ?? 4200;

      const fb = ctx.createGain();
      fb.gain.value = Math.max(0, Math.min(0.85, p[1] ?? 0.42));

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
      shaper.curve = makeDriveCurve(p[0] ?? 0.35);
      shaper.oversample = '2x';

      const tone = ctx.createBiquadFilter();
      tone.type = 'lowpass';
      tone.frequency.value = p[1] ?? 8000;

      const outGain = ctx.createGain();
      outGain.gain.value = Math.pow(10, (p[2] ?? 0) / 20);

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
      const modeIdx = Math.round(p[0] ?? 0);
      filt.type = modeIdx === 1 ? 'highpass' : modeIdx === 2 ? 'bandpass' : 'lowpass';
      filt.frequency.value = Math.max(60, Math.min(18000, p[1] ?? 3200));
      filt.Q.value = Math.max(0.5, Math.min(16, p[2] ?? 2));
      filterMap.set(slot.id, filt);
      liveRefs.set(slot.id, { type: 'FILTER', filter: { node: filt } });

      input.connect(filt);
      filt.connect(wet);
      created.push(filt);
      break;
    }
  }

  return out;
}
