import { DrumSound, Instrument, ROOT_PITCH, Waveform } from '../model/types';

export interface ActiveVoiceHandle {
  stop: (time: number, immediate?: boolean) => void;
  glideTo?: (freq: number, startTime: number, duration: number) => void;
  startTime: number;
  endTime: number;
}

const noiseCache = new WeakMap<BaseAudioContext, AudioBuffer>();

function safeStopSource(node: AudioScheduledSourceNode, stopTime: number): void {
  try {
    node.stop(Math.max(0, stopTime));
  } catch {
    // already stopped or not started
  }
}

function safeDisconnect(node: AudioNode | null | undefined): void {
  if (!node) return;
  try {
    node.disconnect();
  } catch {
    // already disconnected
  }
}

export function getNoiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  const existing = noiseCache.get(ctx);
  if (existing) return existing;
  const length = Math.floor(ctx.sampleRate * 2.0);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  noiseCache.set(ctx, buffer);
  return buffer;
}

export function makeDriveCurve(amount: number): Float32Array<ArrayBuffer> {
  const k = Math.max(0.01, amount) * 28;
  const n = 512;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = Math.tanh(x * (1 + k)) / Math.tanh(1 + k);
  }
  return curve;
}

/**
 * FL Studio Fruity Soft Clipper style saturation curve: linear below threshold,
 * smooth analog knee rounding above threshold so Kick + 808 knock without digital pumping.
 */
export function makeSoftClipCurve(threshold: number, drive: number): Float32Array<ArrayBuffer> {
  const th = Math.max(0.2, Math.min(0.98, threshold));
  const pre = 1 + Math.max(0, Math.min(1, drive)) * 2.2;
  const n = 1024;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) {
    const raw = ((i * 2) / (n - 1) - 1) * pre;
    const absX = Math.abs(raw);
    const sign = raw >= 0 ? 1 : -1;
    if (absX <= th) {
      curve[i] = raw;
    } else {
      const over = (absX - th) / Math.max(0.05, 1 - th);
      curve[i] = sign * (th + (1 - th) * Math.tanh(over));
    }
  }
  return curve;
}

export function midiToFreq(midi: number, finePitchCents = 0): number {
  const safeMidi = Number.isFinite(midi) ? midi : ROOT_PITCH;
  const safeFine = Number.isFinite(finePitchCents) ? finePitchCents : 0;
  return 440 * Math.pow(2, (safeMidi - 69 + safeFine / 100) / 12);
}

function mapWaveform(w: Waveform): OscillatorType {
  switch (String(w ?? 'SAW').toUpperCase()) {
    case 'SAW':
    case 'SAWTOOTH':
      return 'sawtooth';
    case 'SQUARE':
      return 'square';
    case 'TRIANGLE':
      return 'triangle';
    case 'SINE':
      return 'sine';
    default:
      return 'sawtooth';
  }
}

export function triggerInstrumentVoice(
  ctx: BaseAudioContext,
  destination: AudioNode,
  instrument: Instrument,
  options: {
    time: number;
    durationSec: number;
    pitch: number;
    velocity: number; // 0..1
    pan: number; // -1..1
    finePitch?: number;
    sampleBuffers: Map<string, AudioBuffer>;
  }
): ActiveVoiceHandle {
  const { time, durationSec, pitch, velocity, pan, finePitch = 0, sampleBuffers } = options;
  const safeVel = Number.isFinite(velocity) ? Math.max(0.02, Math.min(1, velocity)) : 0.8;
  const safePan = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
  const safeDur = Number.isFinite(durationSec) ? Math.max(0.02, durationSec) : 0.25;
  const safePitch = Number.isFinite(pitch) ? pitch : ROOT_PITCH;
  const safeFine = Number.isFinite(finePitch) ? finePitch : 0;

  // Optional per-note stereo panner
  let targetNode: AudioNode = destination;
  let notePanner: StereoPannerNode | null = null;
  if (Math.abs(safePan) > 0.02 && typeof ctx.createStereoPanner === 'function') {
    notePanner = ctx.createStereoPanner();
    notePanner.pan.setValueAtTime(safePan, time);
    notePanner.connect(destination);
    targetNode = notePanner;
  }

  const wrapPannerCleanup = (handle: ActiveVoiceHandle): ActiveVoiceHandle => {
    if (!notePanner) return handle;
    const pannerRef = notePanner;
    return {
      ...handle,
      stop: (t, immediate = false) => {
        handle.stop(t, immediate);
        if (immediate) {
          safeDisconnect(pannerRef);
        }
      },
    };
  };

  switch (instrument?.type) {
    case 'drum':
      return wrapPannerCleanup(
        triggerDrum(
          ctx,
          targetNode,
          instrument.sound,
          time,
          safeVel,
          (Number.isFinite(instrument.tune) ? instrument.tune : 0) +
            (safePitch - ROOT_PITCH) +
            safeFine / 100,
          Number.isFinite(instrument.decay) ? instrument.decay : 0.85
        )
      );

    case 'bass808':
      return wrapPannerCleanup(
        trigger808(
          ctx,
          targetNode,
          time,
          safeDur,
          midiToFreq(safePitch + (Number.isFinite(instrument.tune) ? instrument.tune : 0), safeFine),
          safeVel,
          Number.isFinite(instrument.decay) ? instrument.decay : 1.0,
          Number.isFinite(instrument.drive) ? instrument.drive : 0.3,
          Number.isFinite(instrument.punch) ? instrument.punch : 0.4,
          Number.isFinite(instrument.glide) ? instrument.glide : 0.08
        )
      );

    case 'synth':
      return wrapPannerCleanup(
        triggerSynth(
          ctx,
          targetNode,
          time,
          safeDur,
          midiToFreq(safePitch, safeFine),
          safeVel,
          instrument
        )
      );

    case 'sampler': {
      const buf = sampleBuffers.get(instrument.sampleId);
      if (!buf) {
        safeDisconnect(notePanner);
        return { stop: () => {}, startTime: time, endTime: time + 0.05 };
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const rootP = Number.isFinite(instrument.rootPitch) ? instrument.rootPitch : ROOT_PITCH;
      const tune = Number.isFinite(instrument.tune) ? instrument.tune : 0;
      const decay = Number.isFinite(instrument.decay) ? instrument.decay : 1;
      const semitones = safePitch - rootP + tune + safeFine / 100;
      src.playbackRate.setValueAtTime(Math.pow(2, semitones / 12), time);

      const env = ctx.createGain();
      const maxDur = Math.max(0.04, buf.duration * Math.max(0.05, decay));
      env.gain.setValueAtTime(safeVel * 0.9, time);
      if (decay < 0.99) {
        env.gain.setValueAtTime(safeVel * 0.9, time + maxDur * 0.65);
        env.gain.exponentialRampToValueAtTime(0.0008, time + maxDur);
      }

      src.connect(env);
      env.connect(targetNode);
      src.onended = () => {
        safeDisconnect(src);
        safeDisconnect(env);
        safeDisconnect(notePanner);
      };
      src.start(time);
      src.stop(time + maxDur + 0.02);

      let stopped = false;
      return wrapPannerCleanup({
        startTime: time,
        endTime: time + maxDur,
        stop: (t, immediate = false) => {
          if (stopped) return;
          stopped = true;
          try {
            env.gain.cancelScheduledValues(t);
            if (immediate) {
              env.gain.setValueAtTime(0.0001, t);
              safeStopSource(src, t);
              safeDisconnect(src);
              safeDisconnect(env);
            } else {
              env.gain.setValueAtTime(Math.max(0.0001, env.gain.value), t);
              env.gain.exponentialRampToValueAtTime(0.0001, t + 0.015);
              safeStopSource(src, t + 0.02);
            }
          } catch {
            // already stopped
          }
        },
      });
    }

    default:
      safeDisconnect(notePanner);
      return { stop: () => {}, startTime: time, endTime: time + 0.05 };
  }
}

function triggerDrum(
  ctx: BaseAudioContext,
  dest: AudioNode,
  sound: DrumSound,
  time: number,
  vel: number,
  tuneSemitones: number,
  decayScale: number
): ActiveVoiceHandle {
  const pitchMult = Math.pow(2, tuneSemitones / 12);
  const d = Math.max(0.1, Math.min(1.5, decayScale));
  const out = ctx.createGain();
  out.gain.setValueAtTime(vel, time);
  out.connect(dest);

  const sources: AudioScheduledSourceNode[] = [];
  let endTime = time + 0.35 * d;
  let stopped = false;

  const stopVoice = (t: number, immediate = false) => {
    if (stopped) return;
    stopped = true;
    try {
      out.gain.cancelScheduledValues(t);
      if (immediate) {
        out.gain.setValueAtTime(0.0001, t);
        sources.forEach((node) => {
          safeStopSource(node, t);
          safeDisconnect(node);
        });
        safeDisconnect(out);
      } else {
        out.gain.setValueAtTime(Math.max(0.0001, out.gain.value), t);
        out.gain.exponentialRampToValueAtTime(0.0001, t + 0.012);
        sources.forEach((node) => safeStopSource(node, t + 0.018));
      }
    } catch {
      // ignore
    }
  };

  switch (sound) {
    case 'KICK': {
      endTime = time + 0.42 * d;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(165 * pitchMult, time);
      osc.frequency.exponentialRampToValueAtTime(52 * pitchMult, time + 0.055);
      osc.frequency.exponentialRampToValueAtTime(38 * pitchMult, endTime);

      gain.gain.setValueAtTime(0.001, time);
      gain.gain.linearRampToValueAtTime(1.15, time + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0008, endTime);

      // Subtle punch click
      const clickOsc = ctx.createOscillator();
      const clickGain = ctx.createGain();
      clickOsc.type = 'triangle';
      clickOsc.frequency.setValueAtTime(920 * pitchMult, time);
      clickOsc.frequency.exponentialRampToValueAtTime(140 * pitchMult, time + 0.014);
      clickGain.gain.setValueAtTime(0.35, time);
      clickGain.gain.exponentialRampToValueAtTime(0.0005, time + 0.018);

      osc.connect(gain);
      gain.connect(out);
      clickOsc.connect(clickGain);
      clickGain.connect(out);

      osc.start(time);
      osc.stop(endTime + 0.02);
      clickOsc.start(time);
      clickOsc.stop(time + 0.025);
      sources.push(osc, clickOsc);
      break;
    }

    case 'SNARE': {
      endTime = time + 0.24 * d;
      // Snare wires noise
      const noise = ctx.createBufferSource();
      noise.buffer = getNoiseBuffer(ctx);
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(1350 * pitchMult, time);
      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.82, time);
      nGain.gain.exponentialRampToValueAtTime(0.001, endTime);
      noise.connect(hp);
      hp.connect(nGain);
      nGain.connect(out);
      noise.start(time);
      noise.stop(endTime + 0.02);

      // Body tone
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(220 * pitchMult, time);
      osc.frequency.exponentialRampToValueAtTime(138 * pitchMult, time + 0.075);
      const oGain = ctx.createGain();
      oGain.gain.setValueAtTime(0.62, time);
      oGain.gain.exponentialRampToValueAtTime(0.001, time + 0.12 * d);
      osc.connect(oGain);
      oGain.connect(out);
      osc.start(time);
      osc.stop(time + 0.14 * d);
      sources.push(noise, osc);
      break;
    }

    case 'CLAP': {
      endTime = time + 0.28 * d;
      const noise = ctx.createBufferSource();
      noise.buffer = getNoiseBuffer(ctx);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1280 * pitchMult, time);
      bp.Q.setValueAtTime(1.4, time);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.001, time);
      // Authentic 3-tap micro burst
      [0, 0.011, 0.022].forEach((offset, idx) => {
        const amp = idx === 2 ? 0.92 : 0.7;
        nGain.gain.setValueAtTime(amp, time + offset);
        nGain.gain.exponentialRampToValueAtTime(0.14, time + offset + 0.009);
      });
      nGain.gain.setValueAtTime(0.76, time + 0.032);
      nGain.gain.exponentialRampToValueAtTime(0.001, endTime);

      noise.connect(bp);
      bp.connect(nGain);
      nGain.connect(out);
      noise.start(time);
      noise.stop(endTime + 0.02);
      sources.push(noise);
      break;
    }

    case 'HAT_CLOSED':
    case 'HAT_OPEN': {
      const isOpen = sound === 'HAT_OPEN';
      endTime = time + (isOpen ? 0.42 : 0.075) * d;
      const noise = ctx.createBufferSource();
      noise.buffer = getNoiseBuffer(ctx);
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(7200 * pitchMult, time);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(10200 * pitchMult, time);
      bp.Q.setValueAtTime(1.1, time);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(isOpen ? 0.56 : 0.64, time);
      nGain.gain.exponentialRampToValueAtTime(0.0008, endTime);

      noise.connect(hp);
      hp.connect(bp);
      bp.connect(nGain);
      nGain.connect(out);
      noise.start(time);
      noise.stop(endTime + 0.02);
      sources.push(noise);

      // Crisp TR-808 metallic shimmer partials (properly gain-enveloped through mGain)
      const mGain = ctx.createGain();
      mGain.gain.setValueAtTime(isOpen ? 0.1 : 0.12, time);
      mGain.gain.exponentialRampToValueAtTime(0.0005, time + (endTime - time) * 0.72);
      mGain.connect(hp);

      [3480, 5210].forEach((freq) => {
        const osc = ctx.createOscillator();
        osc.type = 'square';
        osc.frequency.setValueAtTime(freq * pitchMult, time);
        osc.connect(mGain);
        osc.start(time);
        osc.stop(endTime + 0.01);
        sources.push(osc);
      });
      break;
    }

    case 'RIM': {
      endTime = time + 0.065 * d;
      [480, 1680].forEach((f, idx) => {
        const osc = ctx.createOscillator();
        osc.type = idx === 0 ? 'triangle' : 'sine';
        osc.frequency.setValueAtTime(f * pitchMult, time);
        const g = ctx.createGain();
        g.gain.setValueAtTime(idx === 0 ? 0.65 : 0.45, time);
        g.gain.exponentialRampToValueAtTime(0.001, endTime);
        osc.connect(g);
        g.connect(out);
        osc.start(time);
        osc.stop(endTime + 0.01);
        sources.push(osc);
      });
      break;
    }

    case 'TOM': {
      endTime = time + 0.34 * d;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(175 * pitchMult, time);
      osc.frequency.exponentialRampToValueAtTime(84 * pitchMult, endTime);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.95, time);
      g.gain.exponentialRampToValueAtTime(0.001, endTime);
      osc.connect(g);
      g.connect(out);
      osc.start(time);
      osc.stop(endTime + 0.02);
      sources.push(osc);
      break;
    }

    case 'CRASH': {
      endTime = time + 1.15 * d;
      const noise = ctx.createBufferSource();
      noise.buffer = getNoiseBuffer(ctx);
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(4200 * pitchMult, time);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.55, time);
      g.gain.exponentialRampToValueAtTime(0.0008, endTime);
      noise.connect(hp);
      hp.connect(g);
      g.connect(out);
      noise.start(time);
      noise.stop(endTime + 0.02);
      sources.push(noise);
      break;
    }

    case 'PERC': {
      endTime = time + 0.14 * d;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(640 * pitchMult, time);
      osc.frequency.exponentialRampToValueAtTime(320 * pitchMult, endTime);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.75, time);
      g.gain.exponentialRampToValueAtTime(0.001, endTime);
      osc.connect(g);
      g.connect(out);
      osc.start(time);
      osc.stop(endTime + 0.015);
      sources.push(osc);
      break;
    }

    case 'SHAKER': {
      endTime = time + 0.095 * d;
      const noise = ctx.createBufferSource();
      noise.buffer = getNoiseBuffer(ctx);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(8600 * pitchMult, time);
      bp.Q.setValueAtTime(2.0, time);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, time);
      g.gain.linearRampToValueAtTime(0.5, time + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, endTime);
      noise.connect(bp);
      bp.connect(g);
      g.connect(out);
      noise.start(time);
      noise.stop(endTime + 0.015);
      sources.push(noise);
      break;
    }

    case 'CHHING': {
      // Khmer bronze finger cymbal bell partials
      endTime = time + 0.65 * d;
      const partials = [
        { freq: 2480, amp: 0.34, decay: 0.62 },
        { freq: 3910, amp: 0.24, decay: 0.48 },
        { freq: 5640, amp: 0.16, decay: 0.35 },
        { freq: 7820, amp: 0.1, decay: 0.22 },
      ];
      partials.forEach((p) => {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(p.freq * pitchMult, time);
        const g = ctx.createGain();
        const pEnd = time + p.decay * d;
        g.gain.setValueAtTime(p.amp, time);
        g.gain.exponentialRampToValueAtTime(0.0005, pEnd);
        osc.connect(g);
        g.connect(out);
        osc.start(time);
        osc.stop(pEnd + 0.02);
        sources.push(osc);
      });
      break;
    }

    case 'SKOR': {
      // Khmer goblet hand drum (warm resonant head + palm slap)
      endTime = time + 0.32 * d;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(148 * pitchMult, time);
      osc.frequency.exponentialRampToValueAtTime(102 * pitchMult, time + 0.045);
      osc.frequency.exponentialRampToValueAtTime(92 * pitchMult, endTime);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.92, time);
      g.gain.exponentialRampToValueAtTime(0.001, endTime);
      osc.connect(g);
      g.connect(out);
      osc.start(time);
      osc.stop(endTime + 0.02);

      // Hand slap overtone
      const slap = ctx.createBufferSource();
      slap.buffer = getNoiseBuffer(ctx);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(980 * pitchMult, time);
      bp.Q.setValueAtTime(2.4, time);
      const sg = ctx.createGain();
      sg.gain.setValueAtTime(0.32, time);
      sg.gain.exponentialRampToValueAtTime(0.001, time + 0.045);
      slap.connect(bp);
      bp.connect(sg);
      sg.connect(out);
      slap.start(time);
      slap.stop(time + 0.055);
      sources.push(osc, slap);
      break;
    }

    default: {
      endTime = time + 0.16 * d;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(420 * pitchMult, time);
      osc.frequency.exponentialRampToValueAtTime(160 * pitchMult, endTime);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.7, time);
      g.gain.exponentialRampToValueAtTime(0.001, endTime);
      osc.connect(g);
      g.connect(out);
      osc.start(time);
      osc.stop(endTime + 0.015);
      sources.push(osc);
      break;
    }
  }

  // Disconnect voice output automatically after primary source completes
  if (sources.length > 0) {
    sources[0].onended = () => {
      safeDisconnect(out);
    };
  }

  return {
    startTime: time,
    endTime,
    stop: stopVoice,
  };
}

function trigger808(
  ctx: BaseAudioContext,
  dest: AudioNode,
  time: number,
  durationSec: number,
  freq: number,
  vel: number,
  decaySec: number,
  drive: number,
  punch: number,
  glideTimeSec = 0.08
): ActiveVoiceHandle {
  // Allow up to 520 Hz so octave-up UK Drill / Trap 808 notes & slides sing cleanly
  const safeFreq = Math.max(24, Math.min(520, freq));
  let trackedFreq = safeFreq;
  const totalDur = Math.max(durationSec, Math.min(decaySec, 2.8));
  const endTime = time + totalDur + 0.08;

  const osc = ctx.createOscillator();
  osc.type = 'sine';
  const punchStart = safeFreq * (1 + punch * 2.4);
  const punchDur = 0.028 + punch * 0.025;
  osc.frequency.setValueAtTime(punchStart, time);
  osc.frequency.exponentialRampToValueAtTime(safeFreq, time + punchDur);

  const subHarm = ctx.createOscillator();
  subHarm.type = 'triangle';
  subHarm.frequency.setValueAtTime(punchStart * 2, time);
  subHarm.frequency.exponentialRampToValueAtTime(safeFreq * 2, time + punchDur);
  const subHarmGain = ctx.createGain();
  subHarmGain.gain.setValueAtTime(0.08 + drive * 0.16, time);

  const shaper = ctx.createWaveShaper();
  shaper.curve = makeDriveCurve(drive * 0.72);

  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.setValueAtTime(520 + drive * 1500, time);

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0005, time);
  env.gain.linearRampToValueAtTime(vel * 0.96, time + 0.004);
  env.gain.exponentialRampToValueAtTime(
    Math.max(0.002, vel * 0.62),
    time + Math.max(0.03, Math.min(durationSec, decaySec * 0.65))
  );
  env.gain.exponentialRampToValueAtTime(0.0006, endTime);

  osc.connect(shaper);
  subHarm.connect(subHarmGain);
  subHarmGain.connect(shaper);
  shaper.connect(lp);
  lp.connect(env);
  env.connect(dest);

  osc.onended = () => {
    safeDisconnect(env);
  };

  osc.start(time);
  subHarm.start(time);
  osc.stop(endTime + 0.03);
  subHarm.stop(endTime + 0.03);

  let stopped = false;
  return {
    startTime: time,
    endTime,
    glideTo: (targetFreq: number, slideStart: number, slideDur: number) => {
      const f = Math.max(24, Math.min(680, targetFreq));
      const dur = Math.max(
        0.015,
        glideTimeSec > 0.005 ? Math.min(slideDur, Math.max(glideTimeSec, slideDur * 0.85)) : slideDur
      );
      const startAt = Math.max(time + punchDur * 0.5, slideStart);
      try {
        osc.frequency.cancelScheduledValues(startAt);
        osc.frequency.setValueAtTime(trackedFreq, startAt);
        osc.frequency.exponentialRampToValueAtTime(f, startAt + dur);
        subHarm.frequency.cancelScheduledValues(startAt);
        subHarm.frequency.setValueAtTime(trackedFreq * 2, startAt);
        subHarm.frequency.exponentialRampToValueAtTime(f * 2, startAt + dur);
        trackedFreq = f;
      } catch {
        // ignore if already finished
      }
    },
    stop: (t: number, immediate = false) => {
      if (stopped) return;
      stopped = true;
      try {
        env.gain.cancelScheduledValues(t);
        if (immediate) {
          env.gain.setValueAtTime(0.0001, t);
          safeStopSource(osc, t);
          safeStopSource(subHarm, t);
          safeDisconnect(osc);
          safeDisconnect(subHarm);
          safeDisconnect(env);
        } else {
          env.gain.setValueAtTime(Math.max(0.0005, env.gain.value), t);
          env.gain.exponentialRampToValueAtTime(0.0001, t + 0.022);
          safeStopSource(osc, t + 0.028);
          safeStopSource(subHarm, t + 0.028);
        }
      } catch {
        // ignore
      }
    },
  };
}

function triggerSynth(
  ctx: BaseAudioContext,
  dest: AudioNode,
  time: number,
  durationSec: number,
  freq: number,
  vel: number,
  inst: Extract<Instrument, { type: 'synth' }>
): ActiveVoiceHandle {
  const wf = mapWaveform(inst.waveform);
  const safeFreq = Number.isFinite(freq) ? Math.max(20, Math.min(16000, freq)) : 261.63;
  const detune = Number.isFinite(inst.detune) ? Math.max(0, Math.min(50, inst.detune)) : 10;
  const cutoff = Number.isFinite(inst.cutoff) ? Math.max(0, Math.min(1, inst.cutoff)) : 0.5;
  const resonance = Number.isFinite(inst.resonance) ? Math.max(0, Math.min(1, inst.resonance)) : 0.22;
  const attack = Number.isFinite(inst.attack) ? Math.max(0.004, Math.min(2, inst.attack)) : 0.015;
  const decay = Number.isFinite(inst.decay) ? Math.max(0.02, Math.min(3, inst.decay)) : 0.45;
  const sustain = Number.isFinite(inst.sustain) ? Math.max(0, Math.min(1, inst.sustain)) : 0.55;
  const release = Number.isFinite(inst.release) ? Math.max(0.03, Math.min(4, inst.release)) : 0.35;
  const envAmount = Number.isFinite(inst.envAmount) ? Math.max(0, Math.min(1, inst.envAmount)) : 0.35;

  const osc1 = ctx.createOscillator();
  const osc2 = ctx.createOscillator();
  osc1.type = wf;
  osc2.type = wf;
  osc1.frequency.setValueAtTime(safeFreq, time);
  osc2.frequency.setValueAtTime(safeFreq, time);
  osc1.detune.setValueAtTime(-detune * 0.5, time);
  osc2.detune.setValueAtTime(detune * 0.5, time);

  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  const baseCutoff = 140 * Math.pow(90, cutoff);
  const peakCutoff = Math.min(18000, baseCutoff * (1 + envAmount * 5));
  filter.Q.setValueAtTime(0.6 + resonance * 10, time);
  filter.frequency.setValueAtTime(baseCutoff, time);
  filter.frequency.linearRampToValueAtTime(peakCutoff, time + attack);
  filter.frequency.exponentialRampToValueAtTime(
    Math.max(100, baseCutoff),
    time + attack + Math.max(0.03, decay)
  );

  const amp = ctx.createGain();
  const peakAmp = vel * 0.36;
  const sustainAmp = Math.max(0.001, peakAmp * sustain);
  const atkEnd = time + attack;
  const decEnd = atkEnd + decay;
  const releaseStart = Math.max(time + durationSec, atkEnd);
  const endTime = releaseStart + release;

  amp.gain.setValueAtTime(0.0005, time);
  amp.gain.linearRampToValueAtTime(peakAmp, atkEnd);
  amp.gain.exponentialRampToValueAtTime(sustainAmp, Math.min(decEnd, releaseStart));
  amp.gain.setValueAtTime(sustainAmp, releaseStart);
  amp.gain.exponentialRampToValueAtTime(0.0005, endTime);

  osc1.connect(filter);
  osc2.connect(filter);
  filter.connect(amp);
  amp.connect(dest);

  osc1.onended = () => {
    safeDisconnect(amp);
  };

  osc1.start(time);
  osc2.start(time);
  osc1.stop(endTime + 0.03);
  osc2.stop(endTime + 0.03);

  let stopped = false;
  return {
    startTime: time,
    endTime,
    glideTo: (targetFreq: number, slideStart: number, slideDur: number) => {
      const dur = Math.max(0.015, slideDur);
      try {
        osc1.frequency.setValueAtTime(freq, slideStart);
        osc1.frequency.exponentialRampToValueAtTime(targetFreq, slideStart + dur);
        osc2.frequency.setValueAtTime(freq, slideStart);
        osc2.frequency.exponentialRampToValueAtTime(targetFreq, slideStart + dur);
      } catch {
        // ignore
      }
    },
    stop: (t: number, immediate = false) => {
      if (stopped) return;
      stopped = true;
      try {
        amp.gain.cancelScheduledValues(t);
        if (immediate) {
          amp.gain.setValueAtTime(0.0001, t);
          safeStopSource(osc1, t);
          safeStopSource(osc2, t);
          safeDisconnect(osc1);
          safeDisconnect(osc2);
          safeDisconnect(amp);
        } else {
          amp.gain.setValueAtTime(Math.max(0.0005, amp.gain.value), t);
          amp.gain.exponentialRampToValueAtTime(0.0001, t + 0.02);
          safeStopSource(osc1, t + 0.025);
          safeStopSource(osc2, t + 0.025);
        }
      } catch {
        // ignore
      }
    },
  };
}
