import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import {
  AudioClip,
  Project,
  SWING_PRESETS,
  TICKS_PER_BAR,
  TICKS_PER_BEAT,
} from '../src/model/types';
import { createDefaultMixer, createEmptyProject } from '../src/model/defaults';
import {
  computeAudioClipWindow,
  createEffectSlot,
  computeAudioClipEnvelopePoints,
  resolveAudioClipMixerTrack,
  sliceAudioPeaksForClip,
  sliceClipAtTick,
  computePatternSwingOffsetTicks,
} from '../src/model/operations';
import { parseJbeatString, serializeJbeatWithSamples } from '../src/model/jbeatCodec';
import { JeangBeatAudioEngine } from '../src/audio/audioEngine';
import { buildMixerGraph, setTargetIfChanged } from '../src/audio/mixerGraph';
import { getPadGlideOptions, mapPadVelocityFromY } from '../src/model/padVelocity';
import {
  drumInstrumentCacheKey,
  drumSampleCacheId,
  shouldRenderDrumDropAsAudio,
} from '../src/model/drumClip';
import {
  createChannelStemProject,
  encodeWavBlobToMp3,
  estimateExportPeakMemoryBytes,
} from '../src/model/audioExport';
import { arrayBufferToBase64, blobToBase64Chunks, encodeAudioBufferToWav } from '../src/model/sampleDb';

// ---------------------------------------------------------------------------
// Lightweight Deterministic Web Audio Mock for Engine & Offline Render Tests
// ---------------------------------------------------------------------------

class MockAudioParam {
  public value: number;
  public events: Array<{ op: string; value?: number; time?: number }> = [];

  constructor(initial = 0) {
    this.value = initial;
  }

  setValueAtTime(value: number, time: number): this {
    this.value = value;
    this.events.push({ op: 'setValueAtTime', value, time });
    return this;
  }

  linearRampToValueAtTime(value: number, time: number): this {
    this.value = value;
    this.events.push({ op: 'linearRampToValueAtTime', value, time });
    return this;
  }

  exponentialRampToValueAtTime(value: number, time: number): this {
    this.value = value;
    this.events.push({ op: 'exponentialRampToValueAtTime', value, time });
    return this;
  }

  setTargetAtTime(value: number, time: number): this {
    this.value = value;
    this.events.push({ op: 'setTargetAtTime', value, time });
    return this;
  }

  cancelScheduledValues(time: number): this {
    this.events.push({ op: 'cancelScheduledValues', time });
    return this;
  }
}

class MockAudioNode {
  public readonly kind: string;
  public readonly id: number;
  public connectedTo: MockAudioNode[] = [];
  public disconnectedCount = 0;

  constructor(kind: string, id: number) {
    this.kind = kind;
    this.id = id;
  }

  connect(dest: MockAudioNode): MockAudioNode {
    if (!this.connectedTo.includes(dest)) {
      this.connectedTo.push(dest);
    }
    return dest;
  }

  disconnect(): void {
    this.disconnectedCount += 1;
    this.connectedTo = [];
  }
}

class MockGainNode extends MockAudioNode {
  public gain = new MockAudioParam(1);
  constructor(id: number) {
    super('GainNode', id);
  }
}

class MockStereoPannerNode extends MockAudioNode {
  public pan = new MockAudioParam(0);
  constructor(id: number) {
    super('StereoPannerNode', id);
  }
}

class MockBiquadFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public frequency = new MockAudioParam(1000);
  public Q = new MockAudioParam(1);
  public gain = new MockAudioParam(0);
  constructor(id: number) {
    super('BiquadFilterNode', id);
  }
}

class MockDynamicsCompressorNode extends MockAudioNode {
  public threshold = new MockAudioParam(-24);
  public knee = new MockAudioParam(30);
  public ratio = new MockAudioParam(12);
  public attack = new MockAudioParam(0.003);
  public release = new MockAudioParam(0.25);
  constructor(id: number) {
    super('DynamicsCompressorNode', id);
  }
}

class MockDelayNode extends MockAudioNode {
  public delayTime = new MockAudioParam(0);
  constructor(id: number) {
    super('DelayNode', id);
  }
}

class MockWaveShaperNode extends MockAudioNode {
  public curve: Float32Array | null = null;
  public oversample: OverSampleType = 'none';
  constructor(id: number) {
    super('WaveShaperNode', id);
  }
}

class MockConvolverNode extends MockAudioNode {
  public buffer: MockAudioBuffer | null = null;
  constructor(id: number) {
    super('ConvolverNode', id);
  }
}

class MockAnalyserNode extends MockAudioNode {
  public fftSize = 256;
  public smoothingTimeConstant = 0.8;
  constructor(id: number) {
    super('AnalyserNode', id);
  }
  getFloatTimeDomainData(arr: Float32Array): void {
    arr.fill(0);
  }
}

class MockOscillatorNode extends MockAudioNode {
  public type: OscillatorType = 'sine';
  public frequency = new MockAudioParam(440);
  public detune = new MockAudioParam(0);
  public startedAt: number | null = null;
  public stopCalls: number[] = [];
  public onended: (() => void) | null = null;

  constructor(id: number) {
    super('OscillatorNode', id);
  }

  start(when = 0): void {
    this.startedAt = when;
  }

  stop(when = 0): void {
    this.stopCalls.push(when);
  }
}

class MockAudioBuffer {
  public readonly numberOfChannels: number;
  public readonly length: number;
  public readonly sampleRate: number;
  public readonly duration: number;
  private readonly channels: Float32Array[];

  constructor(channels: number, length: number, sampleRate: number) {
    this.numberOfChannels = channels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = Array.from({ length: channels }, () => new Float32Array(length));
  }

  getChannelData(channel: number): Float32Array {
    return this.channels[channel] ?? this.channels[0];
  }
}

class MockAudioBufferSourceNode extends MockAudioNode {
  public buffer: MockAudioBuffer | null = null;
  public playbackRate = new MockAudioParam(1);
  public detune = new MockAudioParam(0);
  public startCalls: Array<{ when: number; offset?: number; duration?: number }> = [];
  public stopCalls: number[] = [];
  public onended: (() => void) | null = null;

  constructor(id: number) {
    super('AudioBufferSourceNode', id);
  }

  start(when = 0, offset?: number, duration?: number): void {
    this.startCalls.push({ when, offset, duration });
  }

  stop(when = 0): void {
    this.stopCalls.push(when);
  }
}

class MockBaseAudioContext {
  public sampleRate: number;
  public currentTime = 0;
  public state: AudioContextState = 'running';
  public onstatechange: (() => void) | null = null;
  public destination: MockAudioNode;
  private nextId = 1;

  public oscillators: MockOscillatorNode[] = [];
  public bufferSources: MockAudioBufferSourceNode[] = [];
  public gains: MockGainNode[] = [];
  public allNodes: MockAudioNode[] = [];

  constructor(sampleRate = 44100) {
    this.sampleRate = sampleRate;
    this.destination = new MockAudioNode('Destination', 0);
  }

  private track<T extends MockAudioNode>(node: T): T {
    this.allNodes.push(node);
    return node;
  }

  createGain(): MockGainNode {
    const g = this.track(new MockGainNode(this.nextId++));
    this.gains.push(g);
    return g;
  }

  createStereoPanner(): MockStereoPannerNode {
    return this.track(new MockStereoPannerNode(this.nextId++));
  }

  createBiquadFilter(): MockBiquadFilterNode {
    return this.track(new MockBiquadFilterNode(this.nextId++));
  }

  createDynamicsCompressor(): MockDynamicsCompressorNode {
    return this.track(new MockDynamicsCompressorNode(this.nextId++));
  }

  createDelay(): MockDelayNode {
    return this.track(new MockDelayNode(this.nextId++));
  }

  createWaveShaper(): MockWaveShaperNode {
    return this.track(new MockWaveShaperNode(this.nextId++));
  }

  createConvolver(): MockConvolverNode {
    return this.track(new MockConvolverNode(this.nextId++));
  }

  createAnalyser(): MockAnalyserNode {
    return this.track(new MockAnalyserNode(this.nextId++));
  }

  createOscillator(): MockOscillatorNode {
    const osc = this.track(new MockOscillatorNode(this.nextId++));
    this.oscillators.push(osc);
    return osc;
  }

  createBufferSource(): MockAudioBufferSourceNode {
    const src = this.track(new MockAudioBufferSourceNode(this.nextId++));
    this.bufferSources.push(src);
    return src;
  }

  createChannelSplitter(): MockAudioNode {
    return this.track(new MockAudioNode('ChannelSplitterNode', this.nextId++));
  }

  createBuffer(channels: number, length: number, sampleRate: number): MockAudioBuffer {
    return new MockAudioBuffer(channels, length, sampleRate);
  }

  async resume(): Promise<void> {
    this.state = 'running';
  }
}

class MockOfflineAudioContext extends MockBaseAudioContext {
  public readonly channels: number;
  public readonly length: number;

  constructor(channels: number, length: number, sampleRate: number) {
    super(sampleRate);
    this.channels = channels;
    this.length = length;
  }

  async startRendering(): Promise<MockAudioBuffer> {
    return new MockAudioBuffer(this.channels, this.length, this.sampleRate);
  }
}

class FakeIntervalScheduler {
  private nextId = 1;
  private callbacks = new Map<number, () => void>();

  public setInterval = ((callback: TimerHandler) => {
    const id = this.nextId++;
    this.callbacks.set(id, typeof callback === 'function' ? () => callback() : () => undefined);
    return id as unknown as ReturnType<typeof globalThis.setInterval>;
  }) as unknown as typeof globalThis.setInterval;

  public clearInterval = ((id: ReturnType<typeof globalThis.setInterval>) => {
    this.callbacks.delete(Number(id));
  }) as unknown as typeof globalThis.clearInterval;

  fire(): void {
    Array.from(this.callbacks.values()).forEach((callback) => callback());
  }

  get activeCallback(): (() => void) | undefined {
    return this.callbacks.values().next().value;
  }
}

function createAudioBuffer(durationSec: number, sampleRate = 44100): AudioBuffer {
  return new MockAudioBuffer(2, Math.round(durationSec * sampleRate), sampleRate) as unknown as AudioBuffer;
}

function makeEngineWithMocks(
  timers: {
    setInterval?: typeof globalThis.setInterval;
    clearInterval?: typeof globalThis.clearInterval;
  } = {}
) {
  const liveCtx = new MockBaseAudioContext(44100);
  const offlineContexts: MockOfflineAudioContext[] = [];
  const engine = new JeangBeatAudioEngine({
    createAudioContext: () => liveCtx as unknown as AudioContext,
    createOfflineAudioContext: (ch, len, sr) => {
      const off = new MockOfflineAudioContext(ch, len, sr);
      offlineContexts.push(off);
      return off as unknown as OfflineAudioContext;
    },
    ...timers,
  });
  return { engine, liveCtx, offlineContexts };
}

test('Mixer live updates skip unchanged AudioParam targets and still schedule changed values', () => {
  const mixer = createDefaultMixer();
  const context = new MockBaseAudioContext();
  const graph = buildMixerGraph(context as unknown as BaseAudioContext, mixer, 120, false);
  const countTargetEvents = () =>
    context.allNodes
      .flatMap((node) => Object.values(node).filter((value): value is MockAudioParam => value instanceof MockAudioParam))
      .reduce((count, param) => count + param.events.filter((event) => event.op === 'setTargetAtTime').length, 0);

  graph.updateLiveParams(mixer, 120);
  const firstUpdateCount = countTargetEvents();
  graph.updateLiveParams(mixer, 120);
  assert.equal(countTargetEvents(), firstUpdateCount);

  const automatedFader = graph.tracks.get(1)!.fader.gain;
  setTargetIfChanged(automatedFader, 0.2, context.currentTime, 0.015);
  const afterAutomation = countTargetEvents();
  graph.updateLiveParams(mixer, 120);
  assert.equal(countTargetEvents(), afterAutomation + 1);

  const changedMixer = {
    ...mixer,
    tracks: mixer.tracks.map((track) => (track.index === 1 ? { ...track, volume: 0.65 } : track)),
  };
  graph.updateLiveParams(changedMixer, 120);
  assert.equal(countTargetEvents(), afterAutomation + 2);
  graph.dispose();
});

function makeMinimalProject(): Project {
  const base = createEmptyProject('Test Project');
  return {
    ...base,
    tempo: 120, // 1 beat = 0.5s, 1 bar (384 ticks) = 2.0s
    swing: 0,
    mixer: createDefaultMixer(),
    channels: [
      {
        id: 1,
        name: 'Pad Synth',
        color: 0,
        mixerTrack: 3,
        volume: 0.8,
        pan: 0,
        muted: false,
        solo: false,
        instrument: {
          type: 'synth',
          waveform: 'SAW',
          attack: 0.01,
          decay: 0.3,
          sustain: 0.7,
          release: 2.0,
          cutoff: 4200,
          resonance: 1,
          detune: 0,
          envAmount: 0.4,
        },
      },
      {
        id: 2,
        name: 'Missing Sampler',
        color: 1,
        mixerTrack: 2,
        volume: 0.85,
        pan: 0,
        muted: false,
        solo: false,
        instrument: {
          type: 'sampler',
          sampleId: 'smp_missing_kick',
          rootPitch: 60,
          tune: 0,
          decay: 1,
        },
      },
    ],
    patterns: [
      {
        id: 1,
        name: 'Pat 1',
        color: 0,
        lengthSteps: 32,
        stepTicks: 24,
        notes: {
          1: [],
          2: [],
        },
      },
    ],
    song: {
      tracks: [
        { id: 1, name: 'Audio Bed', muted: false, solo: false, color: 2, mixerTrack: 4 },
        { id: 2, name: 'Legacy Track', muted: false, solo: false, color: 3 },
      ],
      clips: [],
      loopStart: -1,
      loopEnd: -1,
    },
    samples: [
      {
        id: 'smp_loop',
        name: 'Guitar Loop.wav',
        durationSec: 8.0,
        sampleRate: 44100,
        category: 'Loops',
        peaks: Array.from({ length: 80 }, (_, i) => (i + 1) / 80),
      },
      {
        id: 'smp_missing_kick',
        name: 'Trap Kick.wav',
        durationSec: 0.5,
        sampleRate: 44100,
        category: 'Drums',
        peaks: [0.9, 0.4],
      },
      {
        id: 'smp_missing_vox',
        name: 'Lead Vocal.wav',
        durationSec: 4.0,
        sampleRate: 44100,
        category: 'Vocals',
        peaks: [0.5, 0.8],
      },
    ],
  };
}

test('Built-in drum one-shots have stable per-configuration cache keys, not 808/synth keys', () => {
  const kick = { type: 'drum' as const, sound: 'KICK' as const, tune: 0, decay: 0.9, chokeGroup: 0 };
  assert.equal(drumInstrumentCacheKey(kick), drumInstrumentCacheKey({ ...kick }));
  assert.notEqual(drumInstrumentCacheKey(kick), drumInstrumentCacheKey({ ...kick, tune: 1 }));
  assert.notEqual(drumSampleCacheId({ ...kick, tune: -1 }), drumSampleCacheId({ ...kick, tune: 1 }));
  assert.equal(shouldRenderDrumDropAsAudio(kick), true);
  assert.equal(shouldRenderDrumDropAsAudio(kick, 'existing-sample'), false);
  assert.equal(
    shouldRenderDrumDropAsAudio({ type: 'bass808', decay: 1, glide: 0.1, drive: 0.3, punch: 0.4, tune: 0 }),
    false
  );
  assert.equal(
    shouldRenderDrumDropAsAudio({ type: 'synth', waveform: 'SINE', cutoff: 0.5, resonance: 0.2, attack: 0.01, decay: 0.2, sustain: 0.5, release: 0.2, detune: 0, envAmount: 0.2 }),
    false
  );
  assert.equal(
    drumInstrumentCacheKey({ type: 'bass808', decay: 1, glide: 0.1, drive: 0.3, punch: 0.4, tune: 0 }),
    null
  );
  assert.equal(
    drumInstrumentCacheKey({ type: 'synth', waveform: 'SINE', cutoff: 0.5, resonance: 0.2, attack: 0.01, decay: 0.2, sustain: 0.5, release: 0.2, detune: 0, envAmount: 0.2 }),
    null
  );
});

test('Built-in drum one-shot offline renderer produces a playable WAV sample', async () => {
  const { engine, offlineContexts } = makeEngineWithMocks();
  const wav = await engine.renderDrumInstrumentToWav({
    type: 'drum', sound: 'KICK', tune: 0, decay: 0.9, chokeGroup: 0,
  });
  assert.equal(wav.type, 'audio/wav');
  assert.ok(wav.size > 44);
  assert.equal(offlineContexts.length, 1);
  assert.equal(offlineContexts[0].oscillators.length, 2);
  const header = new Uint8Array(await wav.slice(0, 12).arrayBuffer());
  assert.equal(String.fromCharCode(...header.slice(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...header.slice(8, 12)), 'WAVE');
});

test('Perform pad velocity maps upper/lower touch zones and supports full velocity', () => {
  assert.equal(mapPadVelocityFromY(0, 0, 100), 40);
  assert.equal(mapPadVelocityFromY(20, 0, 100), 40);
  assert.equal(mapPadVelocityFromY(50, 0, 100), 84);
  assert.equal(mapPadVelocityFromY(80, 0, 100), 127);
  assert.equal(mapPadVelocityFromY(100, 0, 100), 127);
  assert.equal(mapPadVelocityFromY(50, 0, 100, true), 127);
  assert.equal(mapPadVelocityFromY(50, 0, 0), 84);
});

test('PerformPads request auto-glide and recorded slide only for 808 channels', () => {
  assert.deepEqual(getPadGlideOptions('bass808'), { autoGlide: true, slide: true });
  assert.deepEqual(getPadGlideOptions('synth'), { autoGlide: false, slide: false });
});

test('808 auto-glide reuses a sustaining pad voice, while non-pad hits retrigger normally', () => {
  const { engine, liveCtx } = makeEngineWithMocks();
  const project = makeMinimalProject();
  const channel = project.channels[0];
  channel.instrument = {
    type: 'bass808',
    decay: 1.1,
    glide: 0.08,
    drive: 0.3,
    punch: 0.4,
    tune: 0,
  };
  engine.syncProject(project, true);

  liveCtx.currentTime = 1;
  engine.triggerChannelLive(channel, 36, 100, 0.35, { autoGlide: true });
  const originalOscillatorCount = liveCtx.oscillators.length;
  liveCtx.currentTime = 1.05;
  engine.triggerChannelLive(channel, 43, 100, 0.35, { autoGlide: true });

  assert.equal(liveCtx.oscillators.length, originalOscillatorCount, 'a sustaining 808 should glide without spawning a replacement voice');
  assert.ok(liveCtx.oscillators[0].frequency.events.some((event) => event.op === 'cancelScheduledValues'));
  assert.equal(engine.getActiveVoiceCount(), 1);

  liveCtx.currentTime = 1.1;
  engine.triggerChannelLive(channel, 48, 100, 0.35);
  assert.equal(liveCtx.oscillators.length, originalOscillatorCount + 2, 'ordinary keyboard/live hits should keep the existing retrigger behavior');
  assert.equal(engine.getActiveVoiceCount(), 1);
  engine.stop();
});

test('Metro click layers a short rimshot noise with a 200 Hz thump and respects volume/accent', () => {
  const { engine, liveCtx } = makeEngineWithMocks();
  engine.setMetronomeVolume(0.25);
  engine.playCountInClick(true);
  assert.equal(liveCtx.oscillators.length, 1);
  assert.equal(liveCtx.oscillators[0].frequency.events[0].value, 200);
  assert.equal(liveCtx.bufferSources.length, 1);
  assert.equal(liveCtx.bufferSources[0].startCalls[0].duration, 0.03);
  const accentedTone = liveCtx.gains.at(-1)?.gain.events[0].value ?? 0;

  engine.playCountInClick(false);
  const normalTone = liveCtx.gains.at(-1)?.gain.events[0].value ?? 0;
  assert.ok(accentedTone > normalTone, 'beat-one accent should be louder than regular beats');
  assert.equal(accentedTone, 0.0875, 'accent gain should scale with the Metro volume preference');

  engine.setMetronomeVolume(0);
  const oscillatorCount = liveCtx.oscillators.length;
  engine.playCountInClick(true);
  assert.equal(liveCtx.oscillators.length, oscillatorCount, 'zero Metro volume should be silent');
});

test('Channel stem project isolates one unmuted channel at unity and omits Playlist audio clips', () => {
  const project = makeMinimalProject();
  const targetMixerTrack = project.mixer.tracks.find((track) => track.index === 3);
  const soloMixerTrack = project.mixer.tracks.find((track) => track.index === 4);
  assert.ok(targetMixerTrack && soloMixerTrack);
  targetMixerTrack.volume = 0.25;
  targetMixerTrack.muted = true;
  soloMixerTrack.solo = true;
  project.song.clips = [
    {
      type: 'audio', id: 77, trackId: 1, startTick: 0, lengthTicks: 384,
      sampleId: 'smp_loop', name: 'Audio clip', gain: 1, color: 0, muted: false,
    },
  ];
  const stem = createChannelStemProject(project, 1);
  assert.equal(stem.channels.find((channel) => channel.id === 1)?.volume, 1);
  assert.equal(stem.channels.find((channel) => channel.id === 1)?.muted, false);
  assert.equal(stem.channels.find((channel) => channel.id === 2)?.muted, true);
  assert.equal(stem.mixer.tracks.find((track) => track.index === 3)?.volume, 0.8);
  assert.equal(stem.mixer.tracks.find((track) => track.index === 3)?.muted, true);
  assert.equal(stem.mixer.tracks.find((track) => track.index === 4)?.solo, true);
  assert.equal(stem.song.clips.some((clip) => clip.type === 'audio'), false);
  assert.equal(project.channels[0].volume, 0.8, 'stem rendering must not mutate the saved project');
  assert.equal(project.mixer.tracks.find((track) => track.index === 3)?.volume, 0.25, 'stem rendering must not mutate the saved mixer');
});

test('WAV stem/audio data converts into a non-empty MP3 blob at 320 kbps', async () => {
  const wav = encodeAudioBufferToWav(createAudioBuffer(0.1), 16, false);
  const mp3 = await encodeWavBlobToMp3(wav, 320);
  assert.equal(mp3.type, 'audio/mpeg');
  assert.ok(mp3.size > 0);
  const bytes = new Uint8Array(await mp3.arrayBuffer());
  assert.equal(bytes[0], 0xff, 'MP3 must begin with an MPEG frame sync byte');
  assert.equal(bytes[1] & 0xe0, 0xe0, 'MP3 must contain an MPEG frame sync word');
  assert.equal((bytes[1] >> 3) & 0x03, 0x03, '320 kbps encoding must use MPEG-1');
  assert.equal((bytes[1] >> 1) & 0x03, 0x01, 'output must be Layer III');
  assert.equal((bytes[2] >> 4) & 0x0f, 0x0e, 'output must advertise a 320 kbps bitrate');
});

test('Export memory estimate accounts for the offline buffer and multi-stem packaging copies', () => {
  const mix = estimateExportPeakMemoryBytes(1, 60, 'MP3', 16, 'MIX');
  const stemPackBytes = 4 * 120 * 44_100 * 2 * (24 / 8);
  const stems = estimateExportPeakMemoryBytes(4, 120, 'WAV', 24, 'STEMS');
  assert.ok(mix > 44_100 * 2 * 4 * 60, 'mix estimate must include the offline Float32 buffer');
  assert.ok(stemPackBytes < 128 * 1024 * 1024, 'the example pack remains below the ZIP size cap');
  assert.ok(stems > 256 * 1024 * 1024, 'estimate must block JSZip packaging peaks that exceed the memory cap');
  assert.ok(stems > stemPackBytes * 3, 'estimate must allow for JSZip output chunks, concatenation, and the final Blob');
  assert.ok(stems > mix, 'multi-stem ZIP and native handoff copies must increase the estimate');
});

test('Native Base64 chunks concatenate exactly without padding between chunks', async () => {
  const bytes = Uint8Array.from([0, 1, 2, 3, 4, 5, 250, 251]);
  const buffer = bytes.buffer as ArrayBuffer;
  const blob = new Blob([buffer]);
  const chunks: string[] = [];
  for await (const chunk of blobToBase64Chunks(blob, 3)) chunks.push(chunk);
  assert.equal(chunks.join(''), arrayBufferToBase64(buffer));

  const emptyChunks: string[] = [];
  for await (const chunk of blobToBase64Chunks(new Blob(), 3)) emptyChunks.push(chunk);
  assert.deepEqual(emptyChunks, ['']);
});

test('MP3 conversion honors cancellation before allocating encoder buffers', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    encodeWavBlobToMp3(new Blob(), 320, controller.signal),
    (error: Error) => error.name === 'AbortError'
  );
});

test('MP3 conversion checks cancellation during longer encoding jobs', async () => {
  const controller = new AbortController();
  const wav = encodeAudioBufferToWav(createAudioBuffer(1.2), 16, false);
  const cancelTimer = setTimeout(() => controller.abort(), 0);
  try {
    await assert.rejects(
      encodeWavBlobToMp3(wav, 320, controller.signal),
      (error: Error) => error.name === 'AbortError'
    );
  } finally {
    clearTimeout(cancelTimer);
  }
});

// ---------------------------------------------------------------------------
// 1. Playlist Audio Routing Tests
// ---------------------------------------------------------------------------

test('Swing offset follows each pattern grid, including 12/8 triplet steps', () => {
  assert.deepEqual(Array.from(SWING_PRESETS), [0, 0.53, 0.57, 0.6]);
  assert.equal(createEmptyProject('Swing default').swing, 0, 'existing project defaults remain unchanged');
  assert.ok(Math.abs(computePatternSwingOffsetTicks(24, 24, 0.6) - 7.2) < 1e-6);
  assert.ok(Math.abs(computePatternSwingOffsetTicks(32, 32, 0.6) - 9.6) < 1e-6);
  assert.equal(computePatternSwingOffsetTicks(0, 32, 0.6), 0);
  assert.equal(computePatternSwingOffsetTicks(16, 32, 0.6), 0);
  assert.equal(computePatternSwingOffsetTicks(32, 32, 0), 0);
});

test('Per-channel swing inherits project swing, honors explicit zero, and round-trips through the codec', () => {
  const note = {
    id: 'swing-note',
    startTick: 24,
    durationTicks: 24,
    pitch: 60,
    velocity: 100,
    pan: 0,
    finePitch: 0,
  };
  const scheduledOnset = (override: number | undefined) => {
    const timers = new FakeIntervalScheduler();
    const { engine, liveCtx } = makeEngineWithMocks({
      setInterval: timers.setInterval,
      clearInterval: timers.clearInterval,
    });
    const project = makeMinimalProject();
    project.swing = 0.6;
    const channel = project.channels[0];
    if (override === undefined) delete channel.swing;
    else channel.swing = override;
    const pattern = project.patterns[0];
    pattern.notes = { [channel.id]: [note] };
    engine.syncProject(project, true);
    engine.start();
    liveCtx.currentTime = 0.07;
    timers.fire();
    const onset = liveCtx.oscillators
      .map((oscillator) => oscillator.startedAt)
      .find((time) => time !== null && time > 0.12);
    engine.stop();
    return onset;
  };

  const inheritedOnset = scheduledOnset(undefined);
  const overriddenOnset = scheduledOnset(0.2);
  const zeroOnset = scheduledOnset(0);
  const secPerTick = 60 / 120 / TICKS_PER_BEAT;
  assert.ok(inheritedOnset !== undefined && inheritedOnset !== null);
  assert.ok(overriddenOnset !== undefined && overriddenOnset !== null);
  assert.ok(zeroOnset !== undefined && zeroOnset !== null);
  assert.ok(Math.abs(inheritedOnset - (0.03 + (24 + 7.2) * secPerTick)) < 1e-6);
  assert.ok(Math.abs(overriddenOnset - (0.03 + (24 + 2.4) * secPerTick)) < 1e-6);
  assert.ok(Math.abs(zeroOnset - (0.03 + 24 * secPerTick)) < 1e-6);

  const project = makeMinimalProject();
  project.channels[0].swing = 0;
  project.channels[1].swing = 0.37;
  const decoded = parseJbeatString(serializeJbeatWithSamples(project, {})).project;
  assert.equal(decoded.channels[0].swing, 0);
  assert.equal(decoded.channels[1].swing, 0.37);

  const legacy = parseJbeatString(
    JSON.stringify({
      channels: project.channels.map(({ swing: _swing, ...channel }) => channel),
      patterns: project.patterns,
    })
  ).project;
  assert.equal(legacy.channels[0].swing, undefined);
});

test('Scheduler skips stale onsets, re-anchors across loops, ignores canceled wakes, and resumes missed SONG audio at source offset', () => {
  const timers = new FakeIntervalScheduler();
  const { engine, liveCtx } = makeEngineWithMocks({
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
  });
  const project = makeMinimalProject();
  const pattern = project.patterns[0];
  pattern.notes = {
    1: [
      {
        id: 'late-note',
        startTick: 240,
        durationTicks: 24,
        pitch: 60,
        velocity: 105,
        pan: 0,
        finePitch: 0,
      },
    ],
  };
  engine.syncProject(project, true);
  engine.start();
  const initialOscillatorCount = liveCtx.oscillators.length;
  liveCtx.currentTime = 1.25;
  timers.fire();
  const recoveredOscillators = liveCtx.oscillators.slice(initialOscillatorCount);
  assert.ok(recoveredOscillators.some((oscillator) => oscillator.startedAt !== null));
  assert.ok(
    recoveredOscillators.every(
      (oscillator) => oscillator.startedAt !== null && oscillator.startedAt >= liveCtx.currentTime
    ),
    'recovery must not schedule expired notes into the past'
  );
  const staleCallback = timers.activeCallback;
  engine.stop();
  const stoppedOscillatorCount = liveCtx.oscillators.length;
  liveCtx.currentTime = 3;
  staleCallback?.();
  assert.equal(liveCtx.oscillators.length, stoppedOscillatorCount);

  const loopTimers = new FakeIntervalScheduler();
  const loopHarness = makeEngineWithMocks({
    setInterval: loopTimers.setInterval,
    clearInterval: loopTimers.clearInterval,
  });
  const loopProject = makeMinimalProject();
  loopProject.song.clips = [];
  loopProject.song.loopStart = 96;
  loopProject.song.loopEnd = 192;
  loopHarness.engine.syncProject(loopProject, true);
  loopHarness.engine.setPlayMode('SONG');
  loopHarness.engine.start(96);
  loopHarness.liveCtx.currentTime = 3600;
  loopTimers.fire();
  assert.ok(loopHarness.engine.getCurrentTick() >= 96);
  assert.ok(loopHarness.engine.getCurrentTick() < 192);
  loopHarness.engine.stop();

  const songTimers = new FakeIntervalScheduler();
  const songHarness = makeEngineWithMocks({
    setInterval: songTimers.setInterval,
    clearInterval: songTimers.clearInterval,
  });
  const songProject = makeMinimalProject();
  songProject.song.clips = [
    {
      type: 'audio',
      id: 701,
      trackId: 1,
      startTick: 0,
      lengthTicks: 384,
      sampleId: 'smp_recovery',
      name: 'Already scheduled clip',
      gain: 1,
      color: 0,
      muted: false,
    },
    {
      type: 'audio',
      id: 702,
      trackId: 1,
      startTick: 96,
      lengthTicks: 384,
      sampleId: 'smp_recovery',
      name: 'Missed onset clip',
      gain: 1,
      color: 1,
      muted: false,
    },
  ];
  songHarness.engine.registerSampleBuffer('smp_recovery', createAudioBuffer(8));
  songHarness.engine.syncProject(songProject, true);
  songHarness.engine.setPlayMode('SONG');
  songHarness.engine.start(0);
  assert.equal(songHarness.liveCtx.bufferSources.length, 1);
  songHarness.liveCtx.currentTime = 1.25;
  songTimers.fire();
  assert.equal(songHarness.liveCtx.bufferSources.length, 2);
  const resumedClipStart = songHarness.liveCtx.bufferSources[1].startCalls[0];
  assert.ok(resumedClipStart.when >= songHarness.liveCtx.currentTime);
  assert.ok((resumedClipStart.offset ?? 0) > 0.5);
  songHarness.engine.stop();
});

test('Audio clip fade envelope starts and ends at zero and handles overlapping fades safely', () => {
  const clip: AudioClip = {
    type: 'audio',
    id: 99,
    trackId: 1,
    startTick: 0,
    lengthTicks: TICKS_PER_BAR,
    sampleId: 'smp_loop',
    name: 'Faded clip',
    gain: 0.8,
    fadeInSec: 0.5,
    fadeOutSec: 0.5,
    color: 2,
    muted: false,
  };
  const points = computeAudioClipEnvelopePoints(clip, 0, 2, 2);
  assert.deepEqual(points.map((p) => Number(p.elapsedSec.toFixed(2))), [0, 0.5, 1.5, 2]);
  assert.deepEqual(points.map((p) => Number(p.value.toFixed(2))), [0, 1, 1, 0]);

  const shortClip = { ...clip, fadeInSec: 1.5, fadeOutSec: 1.5 };
  const overlapping = computeAudioClipEnvelopePoints(shortClip, 0, 2, 2);
  assert.equal(overlapping[0].value, 0);
  assert.equal(overlapping[overlapping.length - 1].value, 0);
  assert.ok(overlapping.every((p) => p.value >= 0 && p.value <= 1));
});

test('Playlist audio routing resolves per-clip override, track default, and legacy Master fallback', () => {
  const project = makeMinimalProject();

  const clipInheritTrack: AudioClip = {
    type: 'audio',
    id: 101,
    trackId: 1, // Track 1 has mixerTrack: 4
    startTick: 0,
    lengthTicks: TICKS_PER_BAR,
    sampleId: 'smp_loop',
    name: 'Guitar',
    gain: 1,
    color: 2,
    muted: false,
  };
  const clipOverride: AudioClip = {
    ...clipInheritTrack,
    id: 102,
    mixerTrack: 6,
  };
  const clipLegacy: AudioClip = {
    ...clipInheritTrack,
    id: 103,
    trackId: 2, // Track 2 has no mixerTrack -> fallback 0 (Master)
  };

  assert.equal(resolveAudioClipMixerTrack(project, clipInheritTrack), 4);
  assert.equal(resolveAudioClipMixerTrack(project, clipOverride), 6);
  assert.equal(resolveAudioClipMixerTrack(project, clipLegacy), 0);
});

test('Playlist audio clips route into the assigned Mixer insert in both live playback and offline WAV render', async () => {
  const { engine, liveCtx, offlineContexts } = makeEngineWithMocks();
  const project = makeMinimalProject();
  // Route clip onto Insert 4 via Track 1 default, and a second clip overridden to Insert 6
  project.song.clips = [
    {
      type: 'audio',
      id: 201,
      trackId: 1, // default mixerTrack: 4
      startTick: 0,
      lengthTicks: TICKS_PER_BAR,
      sampleId: 'smp_loop',
      name: 'Track Default Clip',
      gain: 0.9,
      color: 2,
      muted: false,
      sourceOffsetSec: 0,
    },
    {
      type: 'audio',
      id: 202,
      trackId: 2, // default Master 0
      startTick: 0,
      lengthTicks: TICKS_PER_BAR,
      sampleId: 'smp_loop',
      name: 'Clip Override',
      gain: 0.8,
      color: 3,
      muted: false,
      mixerTrack: 6,
      sourceOffsetSec: 0.5,
    },
  ];
  engine.registerSampleBuffer('smp_loop', createAudioBuffer(8.0));
  engine.syncProject(project, true);
  engine.setPlayMode('SONG');

  // Live playback: start at tick 96 (mid-clip) in SONG mode
  engine.start(96);
  // Two buffer sources should be active and each connected to a gain -> its mixer insert input
  assert.equal(liveCtx.bufferSources.length, 2);
  const liveInsertNodes = liveCtx.bufferSources.map((src) => {
    const clipGain = src.connectedTo[0];
    assert.equal(clipGain?.kind, 'GainNode');
    const insertInput = clipGain.connectedTo[0];
    assert.ok(insertInput, 'Clip gain must connect to a mixer track input node');
    return insertInput;
  });
  // Track 1 default (Insert 4) and Track 2 clip override (Insert 6) must hit distinct mixer inserts, NOT Master directly
  assert.notEqual(liveInsertNodes[0].id, liveInsertNodes[1].id);
  engine.stop();

  // Offline WAV render: verify identical routing into distinct mixer insert nodes
  const wavBlob = await engine.renderToWav(project, {
    scope: 'SONG',
    bitDepth: 16,
    normalize: false,
  });
  assert.ok(wavBlob.size > 44, 'Rendered WAV should contain header and PCM frames');
  assert.equal(offlineContexts.length, 1);

  const offCtx = offlineContexts[0];
  assert.equal(offCtx.bufferSources.length, 2);
  const offlineInsertNodes = offCtx.bufferSources.map((src) => {
    const clipGain = src.connectedTo[0];
    assert.equal(clipGain?.kind, 'GainNode');
    return clipGain.connectedTo[0];
  });
  assert.notEqual(offlineInsertNodes[0].id, offlineInsertNodes[1].id);
});

test('Offline audio clip rendering schedules gain ramps for non-destructive fades', async () => {
  const { engine, offlineContexts } = makeEngineWithMocks();
  const project = makeMinimalProject();
  project.song.clips = [
    {
      type: 'audio',
      id: 250,
      trackId: 1,
      startTick: 0,
      lengthTicks: TICKS_PER_BAR,
      sampleId: 'smp_loop',
      name: 'Fade test',
      gain: 0.8,
      fadeInSec: 0.5,
      fadeOutSec: 0.5,
      color: 2,
      muted: false,
    },
  ];
  engine.registerSampleBuffer('smp_loop', createAudioBuffer(8));
  await engine.renderToWav(project, { scope: 'SONG', bitDepth: 16, normalize: false });

  const source = offlineContexts[0].bufferSources[0];
  assert.ok(source);
  const clipGain = source.connectedTo[0] as MockGainNode;
  assert.deepEqual(
    clipGain.gain.events.map((event) => ({
      op: event.op,
      value: Number(event.value?.toFixed(2)),
      time: Number(event.time?.toFixed(2)),
    })),
    [
      { op: 'setValueAtTime', value: 0, time: 0 },
      { op: 'linearRampToValueAtTime', value: 0.8, time: 0.5 },
      { op: 'linearRampToValueAtTime', value: 0.8, time: 1.5 },
      { op: 'linearRampToValueAtTime', value: 0, time: 2 },
    ]
  );
});

test('.jbeat codec preserves mixerTrack and sourceOffsetSec and loads legacy projects cleanly', () => {
  const project = makeMinimalProject();
  const drumSourceKey = 'builtin-drum-v1:KICK:-1:0.9:0';
  project.samples.push({
    id: 'smp_drum_cache_test',
    name: 'Rendered Kick',
    durationSec: 0.4,
    sampleRate: 44100,
    peaks: [0.8, 0.4],
    category: 'Drums',
    sourceInstrumentKey: drumSourceKey,
  });
  project.variationPair = { a: 1, b: null };
  project.song.clips = [
    {
      type: 'audio',
      id: 301,
      trackId: 1,
      startTick: 192,
      lengthTicks: 384,
      sampleId: 'smp_loop',
      name: 'Loop Slice',
      gain: 0.85,
      fadeInSec: 0.25,
      fadeOutSec: 0.75,
      color: 2,
      muted: false,
      mixerTrack: 5,
      sourceOffsetSec: 1.75,
    },
  ];

  const encoded = serializeJbeatWithSamples(project, {});
  const decoded = parseJbeatString(encoded);
  const decodedTrack = decoded.project.song.tracks.find((t) => t.id === 1);
  assert.equal(decodedTrack?.mixerTrack, 4);

  const decodedClip = decoded.project.song.clips.find((c) => c.id === 301);
  assert.ok(decodedClip && decodedClip.type === 'audio');
  assert.equal(decodedClip.mixerTrack, 5);
  assert.equal(decodedClip.sourceOffsetSec, 1.75);
  assert.equal(decodedClip.fadeInSec, 0.25);
  assert.equal(decodedClip.fadeOutSec, 0.75);
  assert.deepEqual(decoded.project.variationPair, { a: 1, b: null });
  assert.equal(
    decoded.project.samples.find((sample) => sample.id === 'smp_drum_cache_test')?.sourceInstrumentKey,
    drumSourceKey
  );

  // Legacy project JSON without mixerTrack or sourceOffsetSec
  const legacyRaw = JSON.stringify({
    name: 'Legacy Beat',
    tempo: 120,
    channels: project.channels,
    patterns: project.patterns,
    song: {
      tracks: [{ id: 1, name: 'Track 1', muted: false, solo: false, color: 0 }],
      clips: [
        {
          type: 'audio',
          id: 401,
          trackId: 1,
          startTick: 0,
          lengthTicks: 384,
          sampleId: 'smp_loop',
          name: 'Legacy Audio',
          gain: 1,
          color: 0,
          muted: false,
        },
      ],
    },
  });
  const legacyDecoded = parseJbeatString(legacyRaw);
  const legacyClip = legacyDecoded.project.song.clips[0];
  assert.ok(legacyClip && legacyClip.type === 'audio');
  assert.equal(legacyClip.mixerTrack, undefined);
  assert.equal(legacyClip.sourceOffsetSec, undefined);
  assert.equal(resolveAudioClipMixerTrack(legacyDecoded.project, legacyClip), 0);
});

// ---------------------------------------------------------------------------
// 2. Voice Cleanup Regression Tests (Overlapping Long-Release Notes)
// ---------------------------------------------------------------------------

test('Overlapping long-release voices stay intact during playback and are ALL stopped on Stop, Seek, and Mixer rebuild', () => {
  const { engine, liveCtx } = makeEngineWithMocks();
  const project = makeMinimalProject();
  const synthChannel = project.channels[0];
  engine.syncProject(project, true);

  // Trigger 3 overlapping long-release synth notes on the SAME channel
  liveCtx.currentTime = 1.0;
  engine.triggerChannelLive(synthChannel, 60, 110);
  liveCtx.currentTime = 1.1;
  engine.triggerChannelLive(synthChannel, 64, 110);
  liveCtx.currentTime = 1.2;
  engine.triggerChannelLive(synthChannel, 67, 110);

  // Ordinary playback: all 3 overlapping voices must remain tracked and NOT prematurely stopped
  assert.equal(engine.getActiveVoiceCount(), 3);
  const initialOscs = [...liveCtx.oscillators];
  assert.ok(initialOscs.length >= 3);
  for (const osc of initialOscs) {
    // Only the natural scheduled future release stop (> 1.5s) should exist, not an immediate stop at ~1.1/1.2
    assert.equal(osc.stopCalls.length, 1);
    assert.ok(osc.stopCalls[0] > 2.5, 'Overlapping voice should not be cut off early');
    assert.equal(osc.disconnectedCount, 0);
  }

  // Stop must halt and disconnect ALL 3 overlapping voices
  liveCtx.currentTime = 1.3;
  engine.stop();
  assert.equal(engine.getActiveVoiceCount(), 0);
  for (const osc of initialOscs) {
    assert.ok(osc.stopCalls.length >= 2, 'Each overlapping voice must receive an immediate stop call');
    assert.ok(osc.stopCalls[osc.stopCalls.length - 1] <= 1.35);
    assert.ok(osc.disconnectedCount >= 1, 'Each overlapping voice must disconnect cleanly');
  }

  // Trigger 3 new overlapping notes and verify seekTick cleans all of them
  const oscCountBeforeSeek = liveCtx.oscillators.length;
  liveCtx.currentTime = 2.0;
  engine.triggerChannelLive(synthChannel, 60, 100);
  liveCtx.currentTime = 2.05;
  engine.triggerChannelLive(synthChannel, 67, 100);
  liveCtx.currentTime = 2.1;
  engine.triggerChannelLive(synthChannel, 72, 100);
  assert.equal(engine.getActiveVoiceCount(), 3);

  liveCtx.currentTime = 2.2;
  engine.seekTick(192);
  assert.equal(engine.getActiveVoiceCount(), 0);
  const seekOscs = liveCtx.oscillators.slice(oscCountBeforeSeek);
  for (const osc of seekOscs) {
    assert.ok(osc.stopCalls.length >= 2);
    assert.ok(osc.disconnectedCount >= 1);
  }

  // Trigger 3 new overlapping notes and verify mixer-graph rebuild stops and disconnects every voice
  const oscCountBeforeRebuild = liveCtx.oscillators.length;
  liveCtx.currentTime = 3.0;
  engine.triggerChannelLive(synthChannel, 60, 100);
  liveCtx.currentTime = 3.05;
  engine.triggerChannelLive(synthChannel, 64, 100);
  liveCtx.currentTime = 3.1;
  engine.triggerChannelLive(synthChannel, 67, 100);
  assert.equal(engine.getActiveVoiceCount(), 3);

  const rebuiltProject: Project = {
    ...project,
    mixer: {
      ...project.mixer,
      tracks: project.mixer.tracks.map((t) =>
        t.index === 3 ? { ...t, effects: [...t.effects, createEffectSlot(99, 'REVERB')] } : t
      ),
    },
  };
  liveCtx.currentTime = 3.2;
  engine.syncProject(rebuiltProject);
  assert.equal(engine.getActiveVoiceCount(), 0);
  const rebuildOscs = liveCtx.oscillators.slice(oscCountBeforeRebuild);
  for (const osc of rebuildOscs) {
    assert.ok(osc.stopCalls.length >= 2);
    assert.ok(osc.disconnectedCount >= 1);
  }
});

// ---------------------------------------------------------------------------
// 3. Audio Clip Slicing & Source Offset Tests
// ---------------------------------------------------------------------------

test('Splitting an audio clip advances right-hand sourceOffsetSec accurately and preserves offsets across subsequent cuts and peak slicing', () => {
  const bpm = 120; // 1 beat (96 ticks) = 0.5s, 1 bar (384 ticks) = 2.0s
  const sampleDurSec = 8.0;
  const clip: AudioClip = {
    type: 'audio',
    id: 501,
    trackId: 1,
    startTick: 0,
    lengthTicks: TICKS_PER_BAR * 2, // 768 ticks = 4.0s
    sampleId: 'smp_loop',
    name: 'Guitar Loop',
    gain: 1,
    fadeInSec: 0.2,
    fadeOutSec: 0.4,
    color: 2,
    muted: false,
    mixerTrack: 4,
    sourceOffsetSec: 0.5,
  };

  // Cut at relTicks = 288 (3 beats = 1.5s into clip -> right slice should start at 0.5 + 1.5 = 2.0s)
  const split1 = sliceClipAtTick(clip, 288, bpm, 502, sampleDurSec);
  assert.ok(split1);
  const [left1, right1] = split1;
  assert.equal(left1.type, 'audio');
  assert.equal(right1.type, 'audio');
  assert.equal(left1.fadeInSec, 0.2);
  assert.equal(left1.fadeOutSec, undefined);
  assert.equal(right1.fadeInSec, undefined);
  assert.equal(right1.fadeOutSec, 0.4);
  assert.equal(left1.lengthTicks, 288);
  assert.equal(left1.sourceOffsetSec, 0.5);
  assert.equal(right1.startTick, 288);
  assert.equal(right1.lengthTicks, 480);
  assert.ok(Math.abs((right1.sourceOffsetSec ?? 0) - 2.0) < 1e-6);
  assert.equal(right1.mixerTrack, 4);

  // Split the right slice again at relTicks = 192 (+192 ticks = +1.0s -> right2 offset = 3.0s)
  const split2 = sliceClipAtTick(right1, 192, bpm, 503, sampleDurSec);
  assert.ok(split2);
  const [left2, right2] = split2;
  assert.equal(left2.type, 'audio');
  assert.equal(right2.type, 'audio');
  assert.ok(Math.abs((left2.sourceOffsetSec ?? 0) - 2.0) < 1e-6);
  assert.ok(Math.abs((right2.sourceOffsetSec ?? 0) - 3.0) < 1e-6);
  assert.equal(right2.lengthTicks, 288); // 1.5s remaining

  // Moving right2 to a new timeline position preserves its 3.0s sourceOffsetSec
  const moved: AudioClip = { ...right2, startTick: TICKS_PER_BAR * 4 };
  const winAtStart = computeAudioClipWindow(moved, TICKS_PER_BAR * 4, bpm, sampleDurSec);
  assert.ok(winAtStart);
  assert.equal(winAtStart.startDelaySec, 0);
  assert.ok(Math.abs(winAtStart.offsetSec - 3.0) < 1e-6);
  assert.ok(Math.abs(winAtStart.playDurationSec - 1.5) < 1e-6);

  // Waveform peak slicing selects the matching slice of the peak array
  const peaks = Array.from({ length: 80 }, (_, i) => i);
  const slicedPeaks = sliceAudioPeaksForClip(peaks, right2, bpm, sampleDurSec);
  // right2 starts at 3.0s / 8.0s = index 30, duration 1.5s / 8.0s = 15 bins -> ends around index 45
  assert.equal(slicedPeaks[0], 30);
  assert.equal(slicedPeaks[slicedPeaks.length - 1], 44);
});

// ---------------------------------------------------------------------------
// 4. Offline WAV Loop-Range Rendering & Missing-Sample Detection Tests
// ---------------------------------------------------------------------------

test('Offline LOOP export renders audio clips already in progress before loop start with exact offset, duration, and mixer route', async () => {
  const { engine, offlineContexts } = makeEngineWithMocks();
  const project = makeMinimalProject();
  // Loop range: Bar 2..Bar 3 (ticks 384..768 -> 2.0s..4.0s at 120 BPM)
  project.song.loopStart = TICKS_PER_BAR;
  project.song.loopEnd = TICKS_PER_BAR * 2;
  project.song.clips = [
    // Clip begins BEFORE loop start (at tick 0) with sourceOffsetSec 0.25s and spans 3 bars (6.0s)
    {
      type: 'audio',
      id: 601,
      trackId: 1, // Insert 4
      startTick: 0,
      lengthTicks: TICKS_PER_BAR * 3,
      sampleId: 'smp_loop',
      name: 'Long Guitar Stem',
      gain: 0.9,
      fadeOutSec: 1.0,
      color: 2,
      muted: false,
      sourceOffsetSec: 0.25,
    },
    // Clip starting INSIDE the loop range at Bar 2 Beat 3 (tick 384 + 192 = 576, 1.0s into loop)
    {
      type: 'audio',
      id: 602,
      trackId: 2,
      startTick: TICKS_PER_BAR + TICKS_PER_BEAT * 2,
      lengthTicks: TICKS_PER_BAR,
      sampleId: 'smp_loop',
      name: 'Mid Loop Accent',
      gain: 0.7,
      color: 3,
      muted: false,
      mixerTrack: 7,
      sourceOffsetSec: 1.0,
    },
  ];
  engine.registerSampleBuffer('smp_loop', createAudioBuffer(8.0));

  const wavBlob = await engine.renderToWav(project, {
    scope: 'LOOP',
    bitDepth: 16,
    normalize: false,
  });
  assert.ok(wavBlob.size > 44);
  assert.equal(offlineContexts.length, 1);

  const offCtx = offlineContexts[0];
  assert.equal(offCtx.bufferSources.length, 2);

  // First source: the pre-loop clip triggered right at loop start (when = 0)
  // Expected offset = 0.25s + (384 - 0) ticks * (0.5/96) = 0.25 + 2.0 = 2.25s
  // Expected duration clamped to loop end (768 - 384 = 384 ticks = 2.0s)
  const preLoopStart = offCtx.bufferSources[0].startCalls[0];
  assert.ok(preLoopStart);
  assert.ok(Math.abs(preLoopStart.when - 0) < 1e-6);
  assert.ok(Math.abs((preLoopStart.offset ?? 0) - 2.25) < 1e-6);
  assert.ok(Math.abs((preLoopStart.duration ?? 0) - 2.0) < 1e-6);
  const preLoopGain = offCtx.bufferSources[0].connectedTo[0] as MockGainNode;
  assert.ok(
    preLoopGain.gain.events.every((event) => event.value !== 0),
    'The clip fade-out occurs after this loop range and must not fade the rendered segment'
  );

  // Second source: the in-loop clip triggered 1.0s into the loop, clamped to remaining 1.0s of loop
  const inLoopStart = offCtx.bufferSources[1].startCalls[0];
  assert.ok(inLoopStart);
  assert.ok(Math.abs(inLoopStart.when - 1.0) < 1e-6);
  assert.ok(Math.abs((inLoopStart.offset ?? 0) - 1.0) < 1e-6);
  assert.ok(Math.abs((inLoopStart.duration ?? 0) - 1.0) < 1e-6);
});

test('Pre-export missing sample detection reports unresolved samples in scope and ignores muted or out-of-range items', () => {
  const { engine } = makeEngineWithMocks();
  const project = makeMinimalProject();
  project.song.loopStart = TICKS_PER_BAR;
  project.song.loopEnd = TICKS_PER_BAR * 2;
  // Add notes on sampler channel 2 inside pattern 1
  project.patterns[0].notes[2] = [
    {
      id: 'n1',
      startTick: 0,
      durationTicks: 48,
      pitch: 60,
      velocity: 100,
      pan: 0,
      finePitch: 0,
    },
  ];
  project.song.clips = [
    // Overlaps loop start -> MUST be flagged as missing
    {
      type: 'audio',
      id: 701,
      trackId: 1,
      startTick: 0,
      lengthTicks: TICKS_PER_BAR * 2,
      sampleId: 'smp_missing_vox',
      name: 'Lead Vocal',
      gain: 1,
      color: 2,
      muted: false,
    },
    // Pattern clip using sampler channel 2 inside loop -> MUST be flagged
    {
      type: 'pattern',
      id: 702,
      trackId: 2,
      startTick: TICKS_PER_BAR,
      lengthTicks: TICKS_PER_BAR,
      patternId: 1,
      muted: false,
    },
    // Clip AFTER loop end -> must NOT be flagged for LOOP scope
    {
      type: 'audio',
      id: 703,
      trackId: 1,
      startTick: TICKS_PER_BAR * 4,
      lengthTicks: TICKS_PER_BAR,
      sampleId: 'smp_after_loop',
      name: 'Outro Stem',
      gain: 1,
      color: 2,
      muted: false,
    },
  ];

  const missingLoop = engine.getMissingRenderSamples(project, 'LOOP');
  const missingIds = missingLoop.map((m) => m.sampleId).sort();
  assert.deepEqual(missingIds, ['smp_missing_kick', 'smp_missing_vox']);

  // Once loaded into sampleBuffers, missing list clears completely
  engine.registerSampleBuffer('smp_missing_kick', createAudioBuffer(0.5));
  engine.registerSampleBuffer('smp_missing_vox', createAudioBuffer(4.0));
  assert.deepEqual(engine.getMissingRenderSamples(project, 'LOOP'), []);
});

// ---------------------------------------------------------------------------
// 5. Transport Behavior Tests (Play, Pause/Resume, Seek, Stop)
// ---------------------------------------------------------------------------

test('Transport supports true Play, Pause preserving playhead, Resume from paused position, Seek, and Stop reset', () => {
  const { engine, liveCtx } = makeEngineWithMocks();
  const project = makeMinimalProject();
  project.song.clips = [
    {
      type: 'audio',
      id: 801,
      trackId: 1,
      startTick: 0,
      lengthTicks: TICKS_PER_BAR * 2,
      sampleId: 'smp_loop',
      name: 'Resume Loop',
      gain: 1,
      color: 2,
      muted: false,
      sourceOffsetSec: 0,
    },
  ];
  engine.registerSampleBuffer('smp_loop', createAudioBuffer(8.0));
  engine.syncProject(project, true);
  engine.setPlayMode('SONG');

  // 1. Start playback at tick 0
  liveCtx.currentTime = 0;
  engine.start(0);
  assert.equal(engine.getIsPlaying(), true);

  // Advance AudioContext clock by 1.03s (anchor starts at 0.03s -> 1.0s elapsed = 2 beats = 192 ticks at 120 BPM)
  liveCtx.currentTime = 1.03;
  const pausedTick = engine.pause();
  assert.equal(engine.getIsPlaying(), false);
  assert.ok(Math.abs(pausedTick - 192) <= 2, `Expected paused tick near 192, got ${pausedTick}`);
  assert.equal(engine.getCurrentTick(), pausedTick);
  assert.equal(engine.getActiveVoiceCount(), 0);

  // 2. Resume playback from pausedTick -> mid-clip audio resumes at ~1.0s offset
  const prevSources = liveCtx.bufferSources.length;
  engine.start(pausedTick);
  assert.equal(engine.getIsPlaying(), true);
  assert.equal(liveCtx.bufferSources.length, prevSources + 1);
  const resumedStart = liveCtx.bufferSources[liveCtx.bufferSources.length - 1].startCalls[0];
  assert.ok(Math.abs((resumedStart.offset ?? 0) - 1.0) < 0.05);

  // 3. Seek while playing moves playhead cleanly and triggers mid-clip audio at new offset (Bar 2 = 2.0s)
  engine.seekTick(TICKS_PER_BAR);
  assert.equal(engine.getIsPlaying(), true);
  assert.equal(engine.getCurrentTick(), TICKS_PER_BAR);
  const seekedStart = liveCtx.bufferSources[liveCtx.bufferSources.length - 1].startCalls[0];
  assert.ok(Math.abs((seekedStart.offset ?? 0) - 2.0) < 0.05);

  // 4. Pause then seek while paused updates tick without restarting playback
  engine.pause();
  assert.equal(engine.getIsPlaying(), false);
  engine.seekTick(96);
  assert.equal(engine.getIsPlaying(), false);
  assert.equal(engine.getCurrentTick(), 96);

  // 5. Stop resets playhead to 0 and clears all active voices
  engine.stop();
  assert.equal(engine.getIsPlaying(), false);
  assert.equal(engine.getCurrentTick(), 0);
  assert.equal(engine.getActiveVoiceCount(), 0);
});

// ---------------------------------------------------------------------------
// 6. Android Release Hardening Configuration Script Verification
// ---------------------------------------------------------------------------

test('configure-android.mjs enforces release WebView hardening and separates debug vs release modes', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jeang-beat-android-test-'));
  try {
    const mainDir = path.join(tmpDir, 'android', 'app', 'src', 'main');
    const assetsDir = path.join(mainDir, 'assets');
    const valuesDir = path.join(mainDir, 'res', 'values');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.mkdirSync(valuesDir, { recursive: true });

    const manifestPath = path.join(mainDir, 'AndroidManifest.xml');
    const capCfgPath = path.join(assetsDir, 'capacitor.config.json');
    const stylesPath = path.join(valuesDir, 'styles.xml');

    fs.writeFileSync(
      manifestPath,
      `<manifest><application android:usesCleartextTraffic="true"><activity android:name=".MainActivity" /></application></manifest>`,
      'utf8'
    );
    fs.writeFileSync(
      stylesPath,
      `<resources><style name="AppTheme.NoActionBar"></style></resources>`,
      'utf8'
    );
    fs.writeFileSync(
      capCfgPath,
      JSON.stringify({
        appId: 'com.echo27studio.jeangbeat',
        android: { allowMixedContent: true, webContentsDebuggingEnabled: true },
      }),
      'utf8'
    );

    const scriptPath = path.resolve('scripts/configure-android.mjs');

    // Run in release mode
    execFileSync('node', [scriptPath, '--mode=release', `--root=${tmpDir}`], { stdio: 'pipe' });
    const releaseCfg = JSON.parse(fs.readFileSync(capCfgPath, 'utf8'));
    const releaseManifest = fs.readFileSync(manifestPath, 'utf8');
    assert.equal(releaseCfg.android.allowMixedContent, false);
    assert.equal(releaseCfg.android.webContentsDebuggingEnabled, false);
    assert.ok(releaseManifest.includes('android:usesCleartextTraffic="false"'));

    // Run in debug mode
    execFileSync('node', [scriptPath, '--mode=debug', `--root=${tmpDir}`], { stdio: 'pipe' });
    const debugCfg = JSON.parse(fs.readFileSync(capCfgPath, 'utf8'));
    assert.equal(debugCfg.android.allowMixedContent, false);
    assert.equal(debugCfg.android.webContentsDebuggingEnabled, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
