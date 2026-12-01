import {
  AudioClip,
  AutoPoint,
  Channel,
  Instrument,
  Note,
  Pattern,
  PlayMode,
  Project,
  ROOT_PITCH,
  TICKS_PER_BEAT,
  TICKS_PER_STEP,
  faderGain,
  patternLengthTicks,
  songLengthTicks,
} from '../model/types';
import {
  computeAudioClipEnvelopePoints,
  computeAudioClipWindow,
  computePatternSwingOffsetTicks,
  resolveAudioClipMixerTrack,
} from '../model/operations';
import { ActiveVoiceHandle, getNoiseBuffer, midiToFreq, triggerInstrumentVoice } from './drumSynth';
import {
  MixerGraphHandle,
  buildMixerGraph,
  mixerTopologySignature,
  setTargetIfChanged,
} from './mixerGraph';
import { encodeAudioBufferToWav } from '../model/sampleDb';

interface ScheduledEvent {
  tick: number;
  channelId: number;
  note: Note;
  patternStepTicks: number;
}

interface ActiveAudioClipHandle {
  src: AudioBufferSourceNode;
  gain: GainNode;
  clipId: number;
  endsAt: number;
}

export interface MissingRenderSample {
  sampleId: string;
  name: string;
  sources: string[];
}

export interface AudioEngineFactoryOptions {
  createAudioContext?: () => AudioContext;
  createOfflineAudioContext?: (
    channels: number,
    length: number,
    sampleRate: number
  ) => OfflineAudioContext;
  setInterval?: typeof globalThis.setInterval;
  clearInterval?: typeof globalThis.clearInterval;
}

export class JeangBeatAudioEngine {
  private ctx: AudioContext | null = null;
  private mixerGraph: MixerGraphHandle | null = null;
  private lastTopologySig = '';
  private project: Project | null = null;
  private sampleBuffers = new Map<string, AudioBuffer>();
  private previewGain: GainNode | null = null;
  private previewVoice: ActiveVoiceHandle | null = null;

  private isPlaying = false;
  private playMode: PlayMode = 'PAT';
  private metronomeEnabled = false;
  private metronomeVolume = 0.65;
  private currentTick = 0;
  private nextTickTime = 0;
  private timerId: ReturnType<typeof globalThis.setInterval> | null = null;
  private schedulerGeneration = 0;

  // Complete active voice registry + mono/choke tracking + Playlist audio clip sources
  private activeVoices = new Set<ActiveVoiceHandle>();
  private chokeVoices = new Map<number, ActiveVoiceHandle>();
  private channelVoices = new Map<number, ActiveVoiceHandle>();
  private activeAudioClips = new Set<ActiveAudioClipHandle>();
  private channelActivity = new Map<number, number>(); // channelId -> timestamp ms
  private contextStateListeners = new Set<(state: AudioContextState) => void>();

  // Playhead interpolation anchor
  private anchorAudioTime = 0;
  private anchorTick = 0;

  private readonly createAudioContextFn?: () => AudioContext;
  private readonly createOfflineAudioContextFn?: (
    channels: number,
    length: number,
    sampleRate: number
  ) => OfflineAudioContext;
  private readonly setIntervalFn: typeof globalThis.setInterval;
  private readonly clearIntervalFn: typeof globalThis.clearInterval;

  constructor(options?: AudioEngineFactoryOptions) {
    this.createAudioContextFn = options?.createAudioContext;
    this.createOfflineAudioContextFn = options?.createOfflineAudioContext;
    this.setIntervalFn = options?.setInterval ?? globalThis.setInterval.bind(globalThis);
    this.clearIntervalFn = options?.clearInterval ?? globalThis.clearInterval.bind(globalThis);
  }

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      if (this.createAudioContextFn) {
        this.ctx = this.createAudioContextFn();
      } else {
        const AudioCtx =
          globalThis.AudioContext ||
          (globalThis as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        this.ctx = new AudioCtx();
      }
      this.ctx.onstatechange = () => {
        if (!this.ctx) return;
        const nextState = this.ctx.state;
        this.contextStateListeners.forEach((fn) => fn(nextState));
      };
      this.previewGain = this.ctx.createGain();
      this.previewGain.gain.value = 0.85;
      this.previewGain.connect(this.ctx.destination);
      if (this.project) {
        this.rebuildMixer(this.project);
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public onContextStateChange(listener: (state: AudioContextState) => void): () => void {
    this.contextStateListeners.add(listener);
    return () => {
      this.contextStateListeners.delete(listener);
    };
  }

  public getContextState(): AudioContextState | 'uninitialized' {
    return this.ctx?.state ?? 'uninitialized';
  }

  public async resumeContext(): Promise<void> {
    if (this.ctx && this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        // Ignore resume failure prior to user gesture
      }
    }
  }

  public syncProject(project: Project, forceRebuild = false): void {
    this.project = project;
    if (forceRebuild) {
      this.stopAllActiveVoices(true);
      this.lastTopologySig = '';
    }
    if (!this.ctx) return;

    const nextSig = mixerTopologySignature(project.mixer);
    if (forceRebuild || !this.mixerGraph || nextSig !== this.lastTopologySig) {
      this.rebuildMixer(project, nextSig);
    } else {
      // Glitch-free live parameter patch (no node disconnects, reverb/delay tails stay intact!)
      this.mixerGraph.updateLiveParams(project.mixer, project.tempo);
    }
  }

  private rebuildMixer(project: Project, precomputedSig?: string): void {
    if (!this.ctx) return;
    // Always stop and disconnect every live voice before tearing down the mixer graph
    this.stopAllActiveVoices(true);
    if (this.mixerGraph) {
      this.mixerGraph.dispose();
    }
    this.mixerGraph = buildMixerGraph(this.ctx, project.mixer, project.tempo, true);
    this.lastTopologySig = precomputedSig ?? mixerTopologySignature(project.mixer);
  }

  public playCountInClick(accent: boolean): void {
    const ctx = this.ensureContext();
    this.playMetronomeClick(ctx, ctx.currentTime + 0.005, accent);
  }

  public async decodeAndRegisterSample(id: string, arrayBuffer: ArrayBuffer): Promise<AudioBuffer> {
    if (!arrayBuffer || arrayBuffer.byteLength === 0) {
      throw new Error('Empty audio buffer');
    }
    const ctx = this.ensureContext();
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    this.sampleBuffers.set(id, decoded);
    return decoded;
  }

  public registerSampleBuffer(id: string, buffer: AudioBuffer): void {
    this.sampleBuffers.set(id, buffer);
  }

  public hasSampleBuffer(id: string): boolean {
    return this.sampleBuffers.has(id);
  }

  public getSampleBuffer(id: string): AudioBuffer | undefined {
    return this.sampleBuffers.get(id);
  }

  public getActiveVoiceCount(): number {
    this.pruneFinishedVoices(this.ctx?.currentTime ?? 0);
    return this.activeVoices.size + this.activeAudioClips.size;
  }

  public getIsPlaying(): boolean {
    return this.isPlaying;
  }

  public getCurrentTick(): number {
    return this.currentTick;
  }

  private pruneFinishedVoices(now: number): void {
    for (const v of this.activeVoices) {
      if (v.endTime <= now) {
        this.activeVoices.delete(v);
      }
    }
  }

  private stopActiveAudioClips(): void {
    this.activeAudioClips.forEach(({ src, gain }) => {
      try {
        src.onended = null;
        src.stop();
      } catch {
        // already stopped
      }
      try {
        src.disconnect();
      } catch {
        // ignore
      }
      try {
        gain.disconnect();
      } catch {
        // ignore
      }
    });
    this.activeAudioClips.clear();
  }

  private stopAllActiveVoices(immediate = true): void {
    const now = this.ctx?.currentTime ?? 0;
    this.activeVoices.forEach((v) => v.stop(now, immediate));
    this.activeVoices.clear();
    this.chokeVoices.forEach((v) => v.stop(now, immediate));
    this.chokeVoices.clear();
    this.channelVoices.forEach((v) => v.stop(now, immediate));
    this.channelVoices.clear();
    this.stopActiveAudioClips();
  }

  private scheduleAudioClipNode(
    ctx: BaseAudioContext,
    graph: MixerGraphHandle,
    project: Project,
    clip: AudioClip,
    fromTick: number,
    baseAudioTime: number,
    liveMode: boolean,
    maxEndTick?: number
  ): void {
    const buf = this.sampleBuffers.get(clip.sampleId);
    if (!buf) return;

    const effectiveClip =
      maxEndTick !== undefined && clip.startTick + clip.lengthTicks > maxEndTick
        ? {
            ...clip,
            lengthTicks: Math.max(0, maxEndTick - clip.startTick),
          }
        : clip;

    if (effectiveClip.lengthTicks <= 0) return;

    const win = computeAudioClipWindow(effectiveClip, fromTick, project.tempo, buf.duration);
    if (!win) return;

    const targetInsert = resolveAudioClipMixerTrack(project, clip);
    const destNode =
      graph.tracks.get(targetInsert)?.input ?? graph.tracks.get(0)?.input ?? ctx.destination;

    const startTime = baseAudioTime + win.startDelaySec;
    const src = ctx.createBufferSource();
    src.buffer = buf;

    const gain = ctx.createGain();
    const safeGain = Number.isFinite(clip.gain) ? Math.max(0, Math.min(2, clip.gain)) : 0.9;
    const secPerTick = 60 / project.tempo / TICKS_PER_BEAT;
    const totalClipDurationSec = clip.lengthTicks * secPerTick;
    const baseOffsetSec = Number.isFinite(effectiveClip.sourceOffsetSec)
      ? Math.max(0, effectiveClip.sourceOffsetSec ?? 0)
      : 0;
    const elapsedClipSec = Math.max(0, win.offsetSec - baseOffsetSec);
    const envelopePoints = computeAudioClipEnvelopePoints(
      effectiveClip,
      elapsedClipSec,
      win.playDurationSec,
      totalClipDurationSec
    );
    gain.gain.setValueAtTime(safeGain * (envelopePoints[0]?.value ?? 1), startTime);
    for (const point of envelopePoints.slice(1)) {
      gain.gain.linearRampToValueAtTime(
        safeGain * point.value,
        startTime + point.elapsedSec - elapsedClipSec
      );
    }

    src.connect(gain);
    gain.connect(destNode);

    if (liveMode) {
      const handle: ActiveAudioClipHandle = {
        src,
        gain,
        clipId: clip.id,
        endsAt: startTime + win.playDurationSec,
      };
      this.activeAudioClips.add(handle);
      src.onended = () => {
        this.activeAudioClips.delete(handle);
        try {
          src.disconnect();
        } catch {
          // ignore
        }
        try {
          gain.disconnect();
        } catch {
          // ignore
        }
      };
    }

    src.start(startTime, win.offsetSec, win.playDurationSec);
    graph.triggerSidechainDuck(targetInsert, startTime, Math.min(1, safeGain));
  }

  private scheduleMidClipAudioAt(
    ctx: BaseAudioContext,
    graph: MixerGraphHandle,
    project: Project,
    tick: number,
    audioTime: number,
    liveMode: boolean,
    maxEndTick?: number,
    skipClipIds?: ReadonlySet<number>
  ): void {
    const anyTrackSolo = project.song.tracks.some((tr) => tr.solo);

    for (const clip of project.song.clips) {
      if (clip.type !== 'audio' || clip.muted) continue;
      const tr = project.song.tracks.find((x) => x.id === clip.trackId);
      if (tr && (tr.muted || (anyTrackSolo && !tr.solo))) continue;

      const clipEnd = clip.startTick + clip.lengthTicks;
      if (clip.startTick < tick && clipEnd > tick) {
        if (skipClipIds?.has(clip.id)) continue;
        this.scheduleAudioClipNode(
          ctx,
          graph,
          project,
          clip,
          tick,
          audioTime,
          liveMode,
          maxEndTick
        );
      }
    }
  }

  public setPlayMode(mode: PlayMode): void {
    if (this.playMode === mode) return;
    this.playMode = mode;
    if (this.isPlaying) {
      this.stopAllActiveVoices(true);
      this.seekTick(0);
    } else {
      this.currentTick = 0;
      this.anchorTick = 0;
    }
  }

  public setMetronome(enabled: boolean): void {
    this.metronomeEnabled = enabled;
  }

  public setMetronomeVolume(volume: number): void {
    this.metronomeVolume = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0.65;
  }

  public start(startTick?: number): void {
    const ctx = this.ensureContext();
    if (!this.project) return;
    if (!this.mixerGraph) {
      this.rebuildMixer(this.project);
    }

    const resolvedStartTick = Math.max(0, Math.floor(startTick ?? this.currentTick));
    this.stopSchedulerOnly();
    this.stopAllActiveVoices(true);
    this.isPlaying = true;
    this.currentTick = resolvedStartTick;
    this.nextTickTime = ctx.currentTime + 0.03;
    this.anchorAudioTime = this.nextTickTime;
    this.anchorTick = this.currentTick;

    if (this.playMode === 'SONG' && this.currentTick > 0) {
      this.scheduleMidClipAudioAt(
        ctx,
        this.mixerGraph!,
        this.project,
        this.currentTick,
        this.nextTickTime,
        true
      );
    }

    const generation = this.schedulerGeneration;
    this.timerId = this.setIntervalFn(() => {
      if (generation === this.schedulerGeneration) this.schedulerTick();
    }, 22);
    this.schedulerTick();
  }

  /**
   * Pauses playback at the exact live playhead tick without resetting to bar 1.
   */
  public pause(): number {
    const pausedTick = this.isPlaying ? Math.max(0, Math.floor(this.getPlayheadTick())) : this.currentTick;
    this.stopSchedulerOnly();
    this.isPlaying = false;
    this.currentTick = pausedTick;
    this.anchorTick = pausedTick;
    this.stopAllActiveVoices(true);
    return pausedTick;
  }

  /**
   * Stops playback and resets playhead position to bar 1 (tick 0).
   */
  public stop(): void {
    this.stopSchedulerOnly();
    this.isPlaying = false;
    this.currentTick = 0;
    this.anchorTick = 0;
    this.stopAllActiveVoices(true);
  }

  public seekTick(tick: number): void {
    this.stopAllActiveVoices(true);
    this.currentTick = Math.max(0, Math.floor(tick));
    this.anchorTick = this.currentTick;
    if (this.ctx) {
      this.nextTickTime = this.ctx.currentTime + 0.025;
      this.anchorAudioTime = this.nextTickTime;
      if (
        this.isPlaying &&
        this.playMode === 'SONG' &&
        this.project &&
        this.mixerGraph &&
        this.currentTick > 0
      ) {
        this.scheduleMidClipAudioAt(
          this.ctx,
          this.mixerGraph,
          this.project,
          this.currentTick,
          this.nextTickTime,
          true
        );
      }
    }
  }

  private stopSchedulerOnly(): void {
    this.schedulerGeneration += 1;
    if (this.timerId !== null) {
      this.clearIntervalFn(this.timerId);
      this.timerId = null;
    }
  }

  public getPlayheadTick(): number {
    if (!this.isPlaying || !this.ctx || !this.project) return this.currentTick;
    const secPerTick = 60 / this.project.tempo / TICKS_PER_BEAT;
    const elapsedTicks = Math.max(0, (this.ctx.currentTime - this.anchorAudioTime) / secPerTick);
    const range = this.getLoopRange(this.project);
    const span = Math.max(TICKS_PER_STEP, range.end - range.start);
    const raw = this.anchorTick + elapsedTicks;
    if (raw < range.start) return raw;
    return range.start + ((raw - range.start) % span);
  }

  public getChannelActivity(channelId: number): number {
    const last = this.channelActivity.get(channelId);
    if (!last) return 0;
    const age = performance.now() - last;
    if (age > 240) return 0;
    return 1 - age / 240;
  }

  public getTrackMeter(trackIndex: number): { left: number; right: number } {
    if (!this.mixerGraph) return { left: 0, right: 0 };
    return this.mixerGraph.getStereoLevels(trackIndex);
  }

  public getSidechainReduction(trackIndex: number): number {
    if (!this.mixerGraph) return 0;
    return this.mixerGraph.getSidechainReduction(trackIndex);
  }

  /**
   * Audition a channel note live (from Piano Roll keyboard, Perform Pads, or Channel Rack).
   */
  public triggerChannelLive(
    channel: Channel,
    pitch = ROOT_PITCH,
    velocity = 105,
    durationSec = 0.35,
    options: { autoGlide?: boolean } = {}
  ): ActiveVoiceHandle | null {
    const ctx = this.ensureContext();
    if (!this.project) return null;
    if (!this.mixerGraph) this.rebuildMixer(this.project);

    try {
      if (options.autoGlide && channel.instrument.type === 'bass808') {
        const sustainingVoice = this.channelVoices.get(channel.id);
        if (sustainingVoice?.glideTo && sustainingVoice.endTime > ctx.currentTime) {
          sustainingVoice.glideTo(
            midiToFreq(pitch + channel.instrument.tune),
            ctx.currentTime,
            Math.max(0.015, channel.instrument.glide)
          );
          this.channelActivity.set(channel.id, performance.now());
          this.mixerGraph?.triggerSidechainDuck(channel.mixerTrack, ctx.currentTime, velocity / 127);
          return sustainingVoice;
        }
      }

      const dest = this.getChannelDestination(ctx, channel, ctx.currentTime);
      const safeChVol = Number.isFinite(channel.volume) ? channel.volume : 0.8;
      const safeChPan = Number.isFinite(channel.pan) ? channel.pan : 0;
      const handle = triggerInstrumentVoice(ctx, dest, channel.instrument, {
        time: ctx.currentTime,
        durationSec,
        pitch,
        velocity: (velocity / 127) * safeChVol,
        pan: safeChPan,
        sampleBuffers: this.sampleBuffers,
      });

      this.registerChokeAndVoice(channel, handle, ctx.currentTime, true);
      this.channelActivity.set(channel.id, performance.now());
      this.mixerGraph?.triggerSidechainDuck(channel.mixerTrack, ctx.currentTime, velocity / 127);
      return handle;
    } catch {
      // Isolate bad channel state so other sounds keep working
      return null;
    }
  }

  /** MIDI-gated instruments sustain until note-off; drums and samples remain one-shots. */
  public triggerMidiChannelLive(
    channel: Channel,
    pitch: number,
    velocity: number
  ): ActiveVoiceHandle | null {
    const sustained = channel.instrument.type === 'synth' || channel.instrument.type === 'bass808';
    const handle = this.triggerChannelLive(channel, pitch, velocity, sustained ? 600 : 0.35);
    return sustained ? handle : null;
  }

  public releaseLiveChannelNote(handle: ActiveVoiceHandle): void {
    const now = this.ctx?.currentTime ?? 0;
    handle.stop(now, false);
    this.activeVoices.delete(handle);
    for (const [channelId, voice] of this.channelVoices) {
      if (voice === handle) this.channelVoices.delete(channelId);
    }
    for (const [groupId, voice] of this.chokeVoices) {
      if (voice === handle) this.chokeVoices.delete(groupId);
    }
  }

  /**
   * Audition a sound browser item directly on the preview bus.
   */
  public auditionInstrument(instrument: Instrument, pitch = ROOT_PITCH): void {
    const ctx = this.ensureContext();
    if (!this.previewGain) return;
    if (this.previewVoice) {
      this.previewVoice.stop(ctx.currentTime, true);
    }
    try {
      this.previewVoice = triggerInstrumentVoice(ctx, this.previewGain, instrument, {
        time: ctx.currentTime,
        durationSec: instrument.type === 'synth' ? 0.5 : 0.4,
        pitch: instrument.type === 'bass808' ? 36 : pitch,
        velocity: 0.85,
        pan: 0,
        sampleBuffers: this.sampleBuffers,
      });
    } catch {
      // Ignore invalid audition instrument
    }
  }

  public auditionSample(sampleId: string): void {
    this.auditionInstrument(
      { type: 'sampler', sampleId, rootPitch: ROOT_PITCH, tune: 0, decay: 1 },
      ROOT_PITCH
    );
  }

  /** Render a built-in drum voice once to a compact, reusable PCM WAV sample. */
  public async renderDrumInstrumentToWav(instrument: Instrument): Promise<Blob> {
    if (instrument.type !== 'drum') {
      throw new Error('Only built-in drum instruments can be rendered as one-shot clips');
    }
    const sampleRate = 44100;
    const durationSec = 2;
    const offline = this.createOfflineAudioContextFn
      ? this.createOfflineAudioContextFn(2, Math.ceil(sampleRate * durationSec), sampleRate)
      : new OfflineAudioContext(2, Math.ceil(sampleRate * durationSec), sampleRate);
    triggerInstrumentVoice(offline, offline.destination, instrument, {
      time: 0,
      durationSec: 0.5,
      pitch: ROOT_PITCH,
      velocity: 0.95,
      pan: 0,
      sampleBuffers: this.sampleBuffers,
    });
    const rendered = await offline.startRendering();
    return encodeAudioBufferToWav(rendered, 16, false);
  }

  private getLoopRange(project: Project): { start: number; end: number } {
    if (this.playMode === 'PAT') {
      const pat =
        project.patterns.find((p) => p.id === project.currentPatternId) ?? project.patterns[0];
      return { start: 0, end: pat ? patternLengthTicks(pat) : 384 };
    }
    if (project.song.loopStart >= 0 && project.song.loopEnd > project.song.loopStart) {
      return { start: project.song.loopStart, end: project.song.loopEnd };
    }
    return { start: 0, end: songLengthTicks(project.song) };
  }

  private advanceSchedulerCursor(
    sliceCount: number,
    range: { start: number; end: number },
    tickQuantum: number
  ): number {
    let tick = this.currentTick;
    let remainingSlices = Math.max(0, Math.floor(sliceCount));
    if (tick >= range.end) tick = range.start;

    const slicesUntilWrap = Math.max(1, Math.ceil((range.end - tick) / tickQuantum));
    if (remainingSlices < slicesUntilWrap) return tick + remainingSlices * tickQuantum;
    remainingSlices -= slicesUntilWrap;

    // Preserve the existing loop behavior: each wrap returns exactly to range.start.
    const slicesPerLoop = Math.max(1, Math.ceil((range.end - range.start) / tickQuantum));
    return range.start + (remainingSlices % slicesPerLoop) * tickQuantum;
  }

  private recoverStaleScheduler(
    range: { start: number; end: number },
    secPerTick: number,
    tickQuantum: number
  ): void {
    const ctx = this.ctx;
    const project = this.project;
    if (!ctx || !project) return;

    // Keep a small scheduling lead after background throttling; never burst expired onsets.
    const safeStartTime = ctx.currentTime + 0.008;
    if (this.nextTickTime >= safeStartTime) return;

    const sliceDuration = tickQuantum * secPerTick;
    const skippedSlices = Math.max(
      1,
      Math.ceil((safeStartTime - this.nextTickTime) / sliceDuration)
    );
    this.currentTick = this.advanceSchedulerCursor(skippedSlices, range, tickQuantum);
    this.nextTickTime += skippedSlices * sliceDuration;
    this.anchorTick = this.currentTick;
    this.anchorAudioTime = this.nextTickTime;

    if (this.playMode === 'SONG' && this.mixerGraph) {
      const activeClipIds = new Set(
        Array.from(this.activeAudioClips)
          .filter((clip) => clip.endsAt > ctx.currentTime)
          .map((clip) => clip.clipId)
      );
      this.scheduleMidClipAudioAt(
        ctx,
        this.mixerGraph,
        project,
        this.currentTick,
        this.nextTickTime,
        true,
        range.end,
        activeClipIds
      );
    }
  }

  private schedulerTick(): void {
    if (!this.isPlaying || !this.ctx || !this.project) return;

    const lookaheadSec = 0.11;
    const secPerTick = 60 / this.project.tempo / TICKS_PER_BEAT;
    const range = this.getLoopRange(this.project);

    // Step in 6-tick sub-divisions (1/64th note / 1/16 triplet compatible)
    const tickQuantum = 6;
    this.recoverStaleScheduler(range, secPerTick, tickQuantum);

    while (this.nextTickTime < this.ctx.currentTime + lookaheadSec) {
      const sliceStart = this.currentTick;
      const sliceEnd = sliceStart + tickQuantum;

      this.scheduleSlice(
        this.ctx,
        this.mixerGraph!,
        this.project,
        sliceStart,
        sliceEnd,
        this.nextTickTime,
        secPerTick,
        true
      );

      this.currentTick += tickQuantum;
      this.nextTickTime += tickQuantum * secPerTick;

      if (this.currentTick >= range.end) {
        this.currentTick = range.start;
        this.anchorTick = range.start;
        this.anchorAudioTime = this.nextTickTime;
        if (this.playMode === 'SONG' && range.start > 0 && this.mixerGraph) {
          this.scheduleMidClipAudioAt(
            this.ctx,
            this.mixerGraph,
            this.project,
            range.start,
            this.nextTickTime,
            true,
            range.end
          );
        }
      }
    }
  }

  private getChannelDestination(
    ctx: BaseAudioContext,
    channel: Channel,
    time: number,
    graph: MixerGraphHandle | null = this.mixerGraph
  ): AudioNode {
    const bus = graph?.tracks.get(channel.mixerTrack) ?? graph?.tracks.get(0);
    if (!bus) return ctx.destination;

    const safePan = Number.isFinite(channel.pan) ? Math.max(-1, Math.min(1, channel.pan)) : 0;
    if (Math.abs(safePan) > 0.02 && typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(safePan, time);
      panner.connect(bus.input);
      return panner;
    }
    return bus.input;
  }

  private registerChokeAndVoice(
    channel: Channel,
    handle: ActiveVoiceHandle,
    time: number,
    trackGlobally = true
  ): void {
    if (trackGlobally) {
      this.pruneFinishedVoices(this.ctx?.currentTime ?? time);
      this.activeVoices.add(handle);
    }

    if (channel.instrument.type === 'drum' && channel.instrument.chokeGroup > 0) {
      const prev = this.chokeVoices.get(channel.instrument.chokeGroup);
      if (prev && prev.endTime > time) {
        prev.stop(time, false);
        this.activeVoices.delete(prev);
      }
      this.chokeVoices.set(channel.instrument.chokeGroup, handle);
    }
    if (channel.instrument.type === 'bass808') {
      const prev = this.channelVoices.get(channel.id);
      if (prev && prev.endTime > time) {
        prev.stop(time, false);
        this.activeVoices.delete(prev);
      }
    }
    // Store latest voice for FL slide-note glide targeting (older overlapping voices remain tracked in activeVoices)
    this.channelVoices.set(channel.id, handle);
  }

  private scheduleSlice(
    ctx: BaseAudioContext,
    graph: MixerGraphHandle,
    project: Project,
    sliceStart: number,
    sliceEnd: number,
    sliceAudioTime: number,
    secPerTick: number,
    liveMode: boolean,
    forceMode?: PlayMode,
    maxEndTick?: number
  ): void {
    const mode = forceMode ?? this.playMode;
    const anyChSolo = project.channels.some((c) => c.solo);

    // 1. Metronome click on quarter beats
    if (liveMode && this.metronomeEnabled) {
      for (let t = sliceStart; t < sliceEnd; t++) {
        if (t % TICKS_PER_BEAT === 0) {
          const offset = (t - sliceStart) * secPerTick;
          const isDownbeat = t % (TICKS_PER_BEAT * 4) === 0;
          this.playMetronomeClick(ctx, sliceAudioTime + offset, isDownbeat);
        }
      }
    }

    // 2. Collect note events in [sliceStart, sliceEnd)
    const events: ScheduledEvent[] = [];

    if (mode === 'PAT') {
      const pat =
        project.patterns.find((p) => p.id === project.currentPatternId) ?? project.patterns[0];
      if (pat) {
        this.collectPatternNotes(pat, 0, sliceStart, sliceEnd, events);
      }
    } else {
      const anyTrackSolo = project.song.tracks.some((tr) => tr.solo);
      for (const clip of project.song.clips) {
        if (clip.muted) continue;
        const tr = project.song.tracks.find((x) => x.id === clip.trackId);
        if (tr && (tr.muted || (anyTrackSolo && !tr.solo))) continue;

        const clipEnd = clip.startTick + clip.lengthTicks;
        if (clipEnd <= sliceStart || clip.startTick >= sliceEnd) continue;

        if (clip.type === 'pattern') {
          const pat = project.patterns.find((p) => p.id === clip.patternId);
          if (!pat) continue;
          const patLen = patternLengthTicks(pat);
          const relStart = Math.max(0, sliceStart - clip.startTick);
          const relEnd = Math.min(clip.lengthTicks, sliceEnd - clip.startTick);
          const firstLoop = Math.floor(relStart / patLen);
          const lastLoop = Math.floor(Math.max(0, relEnd - 1) / patLen);

          for (let loopIdx = firstLoop; loopIdx <= lastLoop; loopIdx++) {
            const loopOrigin = clip.startTick + loopIdx * patLen;
            const winStart = Math.max(sliceStart, loopOrigin);
            const winEnd = Math.min(sliceEnd, Math.min(clipEnd, loopOrigin + patLen));
            if (winEnd > winStart) {
              this.collectPatternNotes(pat, loopOrigin, winStart, winEnd, events);
            }
          }
        } else if (clip.type === 'audio') {
          // Trigger Audio Clip when its startTick falls inside this slice using unified mixer routing & sourceOffsetSec
          if (clip.startTick >= sliceStart && clip.startTick < sliceEnd) {
            this.scheduleAudioClipNode(
              ctx,
              graph,
              project,
              clip,
              sliceStart,
              sliceAudioTime,
              liveMode,
              maxEndTick
            );
          }
        } else if (clip.type === 'automation') {
          // Sample automation curve at sliceStart
          const relTick = sliceStart - clip.startTick;
          const val = sampleAutomation(clip.points, relTick);
          const target = clip.target;
          if (target.type === 'mixer_volume') {
            const bus = graph.tracks.get(target.track);
            if (bus) setTargetIfChanged(bus.fader.gain, faderGain(val), sliceAudioTime, 0.015);
          } else if (target.type === 'mixer_pan') {
            const bus = graph.tracks.get(target.track);
            if (bus?.panner) setTargetIfChanged(bus.panner.pan, val * 2 - 1, sliceAudioTime, 0.015);
          } else if (target.type === 'effect_mix') {
            const bus = graph.tracks.get(target.track);
            const m = bus?.effectMixNodes.get(target.slotId);
            if (m) {
              setTargetIfChanged(m.wet.gain, val, sliceAudioTime, 0.015);
              setTargetIfChanged(m.dry.gain, 1 - val, sliceAudioTime, 0.015);
            }
          } else if (target.type === 'filter_cutoff') {
            const bus = graph.tracks.get(target.track);
            const f = bus?.effectFilterNodes.get(target.slotId);
            if (f) {
              const hz = 80 * Math.pow(200, val);
              setTargetIfChanged(f.frequency, hz, sliceAudioTime, 0.015);
            }
          }
        }
      }
    }

    // 3. Sort events by tick, placing normal notes before FL slide notes at the same tick
    events.sort(
      (a, b) => a.tick - b.tick || Number(Boolean(a.note.slide)) - Number(Boolean(b.note.slide))
    );

    // Fire collected notes (with swing + slide note portamento + sidechain trigger)
    for (const ev of events) {
      const ch = project.channels.find((c) => c.id === ev.channelId);
      if (!ch || ch.muted || (anyChSolo && !ch.solo)) continue;

      // Apply swing to odd steps on this pattern's selected subdivision grid.
      const swingOffsetTicks = computePatternSwingOffsetTicks(
        ev.note.startTick,
        ev.patternStepTicks,
        ch.swing ?? project.swing
      );

      const noteTime = sliceAudioTime + (ev.tick - sliceStart + swingOffsetTicks) * secPerTick;
      const durSec = Math.max(0.03, ev.note.durationTicks * secPerTick);

      // FL Studio Slide Note handling: glide active voice on this channel!
      if (ev.note.slide) {
        const active = this.channelVoices.get(ch.id);
        if (active && active.glideTo && active.endTime > noteTime) {
          const tuneShift = ch.instrument.type === 'bass808' ? ch.instrument.tune : 0;
          const targetFreq = 440 * Math.pow(2, (ev.note.pitch + tuneShift - 69) / 12);
          active.glideTo(targetFreq, noteTime, durSec);
          continue;
        }
      }

      try {
        const dest = this.getChannelDestination(ctx, ch, noteTime, graph);
        const safeChVol = Number.isFinite(ch.volume) ? ch.volume : 0.8;
        const safeNoteVel = Number.isFinite(ev.note.velocity) ? ev.note.velocity : 100;
        const handle = triggerInstrumentVoice(ctx, dest, ch.instrument, {
          time: noteTime,
          durationSec: durSec,
          pitch: ev.note.pitch,
          velocity: (safeNoteVel / 127) * safeChVol,
          pan: ev.note.pan,
          finePitch: ev.note.finePitch,
          sampleBuffers: this.sampleBuffers,
        });

        this.registerChokeAndVoice(ch, handle, noteTime, liveMode);
        graph.triggerSidechainDuck(ch.mixerTrack, noteTime, ev.note.velocity / 127);

        if (liveMode) {
          const delayMs = Math.max(0, (noteTime - ctx.currentTime) * 1000);
          globalThis.setTimeout(() => {
            this.channelActivity.set(ch.id, performance.now());
          }, delayMs);
        }
      } catch {
        // Never allow a single malformed note/channel to halt playback of remaining tracks
      }
    }
  }

  private collectPatternNotes(
    pattern: Pattern,
    originTick: number,
    winStart: number,
    winEnd: number,
    out: ScheduledEvent[]
  ): void {
    for (const [cidStr, list] of Object.entries(pattern.notes)) {
      const channelId = Number(cidStr);
      for (const note of list) {
        const absTick = originTick + note.startTick;
        if (absTick >= winStart && absTick < winEnd) {
          out.push({ tick: absTick, channelId, note, patternStepTicks: pattern.stepTicks });
        }
      }
    }
  }

  private playMetronomeClick(ctx: BaseAudioContext, time: number, accent: boolean): void {
    if (this.metronomeVolume <= 0) return;

    const volume = this.metronomeVolume;
    const noise = ctx.createBufferSource();
    noise.buffer = getNoiseBuffer(ctx);
    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.setValueAtTime(1400, time);
    highpass.Q.setValueAtTime(0.75, time);
    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime((accent ? 0.3 : 0.18) * volume, time);
    noiseGain.gain.exponentialRampToValueAtTime(0.0005, time + 0.03);
    noise.connect(highpass);
    highpass.connect(noiseGain);
    noiseGain.connect(ctx.destination);
    noise.start(time, 0, 0.03);
    noise.stop(time + 0.035);

    const osc = ctx.createOscillator();
    const toneGain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(200, time);
    toneGain.gain.setValueAtTime((accent ? 0.35 : 0.2) * volume, time);
    toneGain.gain.exponentialRampToValueAtTime(0.0005, time + 0.04);
    osc.connect(toneGain);
    toneGain.connect(ctx.destination);
    osc.start(time);
    osc.stop(time + 0.045);
  }

  private resolveRenderRange(
    project: Project,
    scope: 'PAT' | 'SONG' | 'LOOP'
  ): { startTick: number; endTick: number; mode: PlayMode } {
    if (scope === 'PAT') {
      const pat =
        project.patterns.find((p) => p.id === project.currentPatternId) ?? project.patterns[0];
      return {
        startTick: 0,
        endTick: pat ? patternLengthTicks(pat) : 384,
        mode: 'PAT',
      };
    }
    if (
      scope === 'LOOP' &&
      project.song.loopStart >= 0 &&
      project.song.loopEnd > project.song.loopStart
    ) {
      return {
        startTick: project.song.loopStart,
        endTick: project.song.loopEnd,
        mode: 'SONG',
      };
    }
    return {
      startTick: 0,
      endTick: songLengthTicks(project.song),
      mode: 'SONG',
    };
  }

  /**
   * Pre-export integrity check: detects any unresolved/missing audio samples used by
   * active Sampler channels or overlapping Playlist Audio Clips in the selected render scope.
   */
  public getMissingRenderSamples(
    project: Project,
    scope: 'PAT' | 'SONG' | 'LOOP'
  ): MissingRenderSample[] {
    const { startTick, endTick, mode } = this.resolveRenderRange(project, scope);
    const missingMap = new Map<string, MissingRenderSample>();

    const recordMissing = (sampleId: string, fallbackName: string, sourceLabel: string) => {
      if (!sampleId || this.sampleBuffers.has(sampleId)) return;
      const sampleMeta = project.samples.find((s) => s.id === sampleId);
      const name = sampleMeta?.name || fallbackName || sampleId;
      const existing = missingMap.get(sampleId);
      if (existing) {
        if (!existing.sources.includes(sourceLabel)) {
          existing.sources.push(sourceLabel);
        }
      } else {
        missingMap.set(sampleId, { sampleId, name, sources: [sourceLabel] });
      }
    };

    const anyChSolo = project.channels.some((c) => c.solo);
    const activeSamplerChannels = project.channels.filter(
      (c) => c.instrument.type === 'sampler' && !c.muted && (!anyChSolo || c.solo)
    );

    const inspectPatternForMissingSamplers = (pat: Pattern) => {
      for (const ch of activeSamplerChannels) {
        if (ch.instrument.type !== 'sampler') continue;
        const notes = pat.notes[ch.id];
        if (notes && notes.length > 0) {
          recordMissing(ch.instrument.sampleId, ch.name, `Channel: ${ch.name}`);
        }
      }
    };

    if (mode === 'PAT') {
      const pat =
        project.patterns.find((p) => p.id === project.currentPatternId) ?? project.patterns[0];
      if (pat) inspectPatternForMissingSamplers(pat);
    } else {
      const anyTrackSolo = project.song.tracks.some((tr) => tr.solo);
      const checkedPatternIds = new Set<number>();

      for (const clip of project.song.clips) {
        if (clip.muted) continue;
        const tr = project.song.tracks.find((x) => x.id === clip.trackId);
        if (tr && (tr.muted || (anyTrackSolo && !tr.solo))) continue;

        const clipEnd = clip.startTick + clip.lengthTicks;
        if (clipEnd <= startTick || clip.startTick >= endTick) continue;

        if (clip.type === 'audio') {
          recordMissing(clip.sampleId, clip.name, `Audio Clip: ${clip.name}`);
        } else if (clip.type === 'pattern' && !checkedPatternIds.has(clip.patternId)) {
          checkedPatternIds.add(clip.patternId);
          const pat = project.patterns.find((p) => p.id === clip.patternId);
          if (pat) inspectPatternForMissingSamplers(pat);
        }
      }
    }

    return Array.from(missingMap.values());
  }

  /**
   * Offline high-precision WAV renderer using OfflineAudioContext.
   */
  public async renderToWav(
    project: Project,
    options: {
      scope: 'PAT' | 'SONG' | 'LOOP';
      bitDepth: 16 | 24;
      normalize: boolean;
      onProgress?: (pct: number) => void;
    }
  ): Promise<Blob> {
    options.onProgress?.(10);
    const sampleRate = 44100;
    const secPerTick = 60 / project.tempo / TICKS_PER_BEAT;
    const { startTick, endTick, mode } = this.resolveRenderRange(project, options.scope);

    const tailSec = 1.6; // allow reverb/delay tails to ring out cleanly
    const durationSec = Math.max(0.5, (endTick - startTick) * secPerTick + tailSec);
    const totalFrames = Math.ceil(durationSec * sampleRate);

    const offline = this.createOfflineAudioContextFn
      ? this.createOfflineAudioContextFn(2, totalFrames, sampleRate)
      : new OfflineAudioContext(2, totalFrames, sampleRate);
    const offlineGraph = buildMixerGraph(offline, project.mixer, project.tempo, false);

    // Preserve active voice maps cleanly for offline render
    const savedChokes = this.chokeVoices;
    const savedVoices = this.channelVoices;
    this.chokeVoices = new Map();
    this.channelVoices = new Map();

    try {
      // Schedule any audio clips already in progress at loop/song startTick using exact live offset & routing logic
      if (mode === 'SONG' && startTick > 0) {
        this.scheduleMidClipAudioAt(
          offline,
          offlineGraph,
          project,
          startTick,
          0,
          false,
          options.scope === 'LOOP' ? endTick : undefined
        );
      }

      const tickQuantum = 6;
      const clampEnd = options.scope === 'LOOP' ? endTick : undefined;
      for (let t = startTick; t < endTick; t += tickQuantum) {
        const audioTime = (t - startTick) * secPerTick;
        this.scheduleSlice(
          offline,
          offlineGraph,
          project,
          t,
          Math.min(endTick, t + tickQuantum),
          audioTime,
          secPerTick,
          false,
          mode,
          clampEnd
        );
      }
      options.onProgress?.(45);
      const rendered = await offline.startRendering();
      options.onProgress?.(85);
      const blob = encodeAudioBufferToWav(rendered, options.bitDepth, options.normalize);
      options.onProgress?.(100);
      return blob;
    } finally {
      this.chokeVoices = savedChokes;
      this.channelVoices = savedVoices;
      offlineGraph.dispose();
    }
  }
}

function sampleAutomation(points: AutoPoint[], tick: number): number {
  if (points.length === 0) return 0.8;
  if (tick <= points[0].tick) return points[0].value;
  if (tick >= points[points.length - 1].tick) return points[points.length - 1].value;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (tick >= a.tick && tick <= b.tick) {
      const span = Math.max(1, b.tick - a.tick);
      const frac = (tick - a.tick) / span;
      return a.value + (b.value - a.value) * frac;
    }
  }
  return points[points.length - 1].value;
}

export const audioEngine = new JeangBeatAudioEngine();
