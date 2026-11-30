import {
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
import { ActiveVoiceHandle, triggerInstrumentVoice } from './drumSynth';
import { MixerGraphHandle, buildMixerGraph, mixerTopologySignature } from './mixerGraph';
import { encodeAudioBufferToWav } from '../model/sampleDb';

interface ScheduledEvent {
  tick: number;
  channelId: number;
  note: Note;
}

class JeangBeatAudioEngine {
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
  private currentTick = 0;
  private nextTickTime = 0;
  private timerId: number | null = null;

  // Choke group, active melodic voices, and active Playlist audio clip sources
  private chokeVoices = new Map<number, ActiveVoiceHandle>();
  private channelVoices = new Map<number, ActiveVoiceHandle>();
  private activeAudioClips = new Set<AudioBufferSourceNode>();
  private channelActivity = new Map<number, number>(); // channelId -> timestamp ms

  // Playhead interpolation anchor
  private anchorAudioTime = 0;
  private anchorTick = 0;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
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

  public syncProject(project: Project, forceRebuild = false): void {
    this.project = project;
    if (forceRebuild) {
      this.stopAllActiveVoices();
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

  private stopActiveAudioClips(): void {
    this.activeAudioClips.forEach((src) => {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // already stopped
      }
    });
    this.activeAudioClips.clear();
  }

  private stopAllActiveVoices(): void {
    const now = this.ctx?.currentTime ?? 0;
    this.chokeVoices.forEach((v) => v.stop(now));
    this.chokeVoices.clear();
    this.channelVoices.forEach((v) => v.stop(now));
    this.channelVoices.clear();
    this.stopActiveAudioClips();
  }

  private triggerMidClipAudioAt(tick: number, audioTime: number): void {
    if (!this.ctx || !this.mixerGraph || !this.project || this.playMode !== 'SONG') return;
    const project = this.project;
    const secPerTick = 60 / project.tempo / TICKS_PER_BEAT;
    const anyTrackSolo = project.song.tracks.some((tr) => tr.solo);

    for (const clip of project.song.clips) {
      if (clip.type !== 'audio' || clip.muted) continue;
      const tr = project.song.tracks.find((x) => x.id === clip.trackId);
      if (tr && (tr.muted || (anyTrackSolo && !tr.solo))) continue;

      const clipEnd = clip.startTick + clip.lengthTicks;
      if (clip.startTick < tick && clipEnd > tick) {
        const buf = this.sampleBuffers.get(clip.sampleId);
        if (!buf) continue;
        const offsetSec = (tick - clip.startTick) * secPerTick;
        const remainingSec = (clipEnd - tick) * secPerTick;
        if (offsetSec >= buf.duration || remainingSec <= 0.01) continue;

        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        const gain = this.ctx.createGain();
        const safeGain = Number.isFinite(clip.gain) ? Math.max(0, Math.min(2, clip.gain)) : 0.9;
        gain.gain.setValueAtTime(safeGain, audioTime);
        const masterIn = this.mixerGraph.tracks.get(0)?.input ?? this.ctx.destination;
        src.connect(gain);
        gain.connect(masterIn);
        const playDur = Math.min(buf.duration - offsetSec, remainingSec);
        this.activeAudioClips.add(src);
        src.onended = () => {
          this.activeAudioClips.delete(src);
          try {
            gain.disconnect();
          } catch {
            // ignore
          }
        };
        src.start(audioTime, offsetSec, playDur);
      }
    }
  }

  public setPlayMode(mode: PlayMode): void {
    if (this.playMode === mode) return;
    this.playMode = mode;
    if (this.isPlaying) {
      this.stopAllActiveVoices();
      this.seekTick(0);
    }
  }

  public setMetronome(enabled: boolean): void {
    this.metronomeEnabled = enabled;
  }

  public start(startTick = 0): void {
    const ctx = this.ensureContext();
    if (!this.project) return;
    if (!this.mixerGraph) {
      this.rebuildMixer(this.project);
    }

    this.stopSchedulerOnly();
    this.stopAllActiveVoices();
    this.isPlaying = true;
    this.currentTick = Math.max(0, Math.floor(startTick));
    this.nextTickTime = ctx.currentTime + 0.03;
    this.anchorAudioTime = this.nextTickTime;
    this.anchorTick = this.currentTick;

    if (this.playMode === 'SONG' && this.currentTick > 0) {
      this.triggerMidClipAudioAt(this.currentTick, this.nextTickTime);
    }

    this.timerId = window.setInterval(() => this.schedulerTick(), 22);
    this.schedulerTick();
  }

  public stop(): void {
    this.stopSchedulerOnly();
    this.isPlaying = false;
    this.currentTick = 0;
    this.anchorTick = 0;
    this.stopAllActiveVoices();
  }

  public seekTick(tick: number): void {
    this.stopAllActiveVoices();
    this.currentTick = Math.max(0, Math.floor(tick));
    if (this.ctx) {
      this.nextTickTime = this.ctx.currentTime + 0.025;
      this.anchorAudioTime = this.nextTickTime;
      this.anchorTick = this.currentTick;
      if (this.isPlaying && this.playMode === 'SONG' && this.currentTick > 0) {
        this.triggerMidClipAudioAt(this.currentTick, this.nextTickTime);
      }
    }
  }

  private stopSchedulerOnly(): void {
    if (this.timerId !== null) {
      clearInterval(this.timerId);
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
  public triggerChannelLive(channel: Channel, pitch = ROOT_PITCH, velocity = 105): void {
    const ctx = this.ensureContext();
    if (!this.project) return;
    if (!this.mixerGraph) this.rebuildMixer(this.project);

    try {
      const dest = this.getChannelDestination(ctx, channel, ctx.currentTime);
      const safeChVol = Number.isFinite(channel.volume) ? channel.volume : 0.8;
      const safeChPan = Number.isFinite(channel.pan) ? channel.pan : 0;
      const handle = triggerInstrumentVoice(ctx, dest, channel.instrument, {
        time: ctx.currentTime,
        durationSec: 0.35,
        pitch,
        velocity: (velocity / 127) * safeChVol,
        pan: safeChPan,
        sampleBuffers: this.sampleBuffers,
      });

      this.registerChokeAndVoice(channel, handle, ctx.currentTime);
      this.channelActivity.set(channel.id, performance.now());
      this.mixerGraph?.triggerSidechainDuck(channel.mixerTrack, ctx.currentTime, velocity / 127);
    } catch {
      // Isolate bad channel state so other sounds keep working
    }
  }

  /**
   * Audition a sound browser item directly on the preview bus.
   */
  public auditionInstrument(instrument: Instrument, pitch = ROOT_PITCH): void {
    const ctx = this.ensureContext();
    if (!this.previewGain) return;
    if (this.previewVoice) {
      this.previewVoice.stop(ctx.currentTime);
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
    this.auditionInstrument({ type: 'sampler', sampleId, rootPitch: ROOT_PITCH, tune: 0, decay: 1 }, ROOT_PITCH);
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

  private schedulerTick(): void {
    if (!this.isPlaying || !this.ctx || !this.project) return;

    const lookaheadSec = 0.11;
    const secPerTick = 60 / this.project.tempo / TICKS_PER_BEAT;
    const range = this.getLoopRange(this.project);

    // Step in 6-tick sub-divisions (1/64th note / 1/16 triplet compatible)
    const tickQuantum = 6;

    while (this.nextTickTime < this.ctx.currentTime + lookaheadSec) {
      const sliceStart = this.currentTick;
      const sliceEnd = sliceStart + tickQuantum;

      this.scheduleSlice(this.ctx, this.mixerGraph!, this.project, sliceStart, sliceEnd, this.nextTickTime, secPerTick, true);

      this.currentTick += tickQuantum;
      this.nextTickTime += tickQuantum * secPerTick;

      if (this.currentTick >= range.end) {
        this.currentTick = range.start;
        this.anchorTick = range.start;
        this.anchorAudioTime = this.nextTickTime;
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

  private registerChokeAndVoice(channel: Channel, handle: ActiveVoiceHandle, time: number): void {
    if (channel.instrument.type === 'drum' && channel.instrument.chokeGroup > 0) {
      const prev = this.chokeVoices.get(channel.instrument.chokeGroup);
      if (prev && prev.endTime > time) {
        prev.stop(time);
      }
      this.chokeVoices.set(channel.instrument.chokeGroup, handle);
    }
    if (channel.instrument.type === 'bass808') {
      const prev = this.channelVoices.get(channel.id);
      if (prev && prev.endTime > time) {
        prev.stop(time);
      }
    }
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
    forceMode?: PlayMode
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
          // Trigger Audio Clip when its startTick falls inside this slice
          if (clip.startTick >= sliceStart && clip.startTick < sliceEnd) {
            const buf = this.sampleBuffers.get(clip.sampleId);
            if (buf) {
              const offset = (clip.startTick - sliceStart) * secPerTick;
              const src = ctx.createBufferSource();
              src.buffer = buf;
              const gain = ctx.createGain();
              const safeGain = Number.isFinite(clip.gain) ? Math.max(0, Math.min(2, clip.gain)) : 0.9;
              gain.gain.setValueAtTime(safeGain, sliceAudioTime + offset);
              const masterIn = graph.tracks.get(0)?.input ?? ctx.destination;
              src.connect(gain);
              gain.connect(masterIn);
              const clipSec = Math.max(0.02, clip.lengthTicks * secPerTick);
              if (liveMode) {
                this.activeAudioClips.add(src);
                src.onended = () => {
                  this.activeAudioClips.delete(src);
                  try {
                    gain.disconnect();
                  } catch {
                    // ignore
                  }
                };
              }
              src.start(sliceAudioTime + offset, 0, Math.min(buf.duration, clipSec));
            }
          }
        } else if (clip.type === 'automation') {
          // Sample automation curve at sliceStart
          const relTick = sliceStart - clip.startTick;
          const val = sampleAutomation(clip.points, relTick);
          const target = clip.target;
          if (target.type === 'mixer_volume') {
            const bus = graph.tracks.get(target.track);
            bus?.fader.gain.setTargetAtTime(faderGain(val), sliceAudioTime, 0.015);
          } else if (target.type === 'mixer_pan') {
            const bus = graph.tracks.get(target.track);
            bus?.panner?.pan.setTargetAtTime(val * 2 - 1, sliceAudioTime, 0.015);
          } else if (target.type === 'effect_mix') {
            const bus = graph.tracks.get(target.track);
            const m = bus?.effectMixNodes.get(target.slotId);
            if (m) {
              m.wet.gain.setTargetAtTime(val, sliceAudioTime, 0.015);
              m.dry.gain.setTargetAtTime(1 - val, sliceAudioTime, 0.015);
            }
          } else if (target.type === 'filter_cutoff') {
            const bus = graph.tracks.get(target.track);
            const f = bus?.effectFilterNodes.get(target.slotId);
            if (f) {
              const hz = 80 * Math.pow(200, val);
              f.frequency.setTargetAtTime(hz, sliceAudioTime, 0.015);
            }
          }
        }
      }
    }

    // 3. Sort events by tick, placing normal notes before FL slide notes at the same tick
    events.sort((a, b) => a.tick - b.tick || Number(Boolean(a.note.slide)) - Number(Boolean(b.note.slide)));

    // Fire collected notes (with swing + slide note portamento + sidechain trigger)
    for (const ev of events) {
      const ch = project.channels.find((c) => c.id === ev.channelId);
      if (!ch || ch.muted || (anyChSolo && !ch.solo)) continue;

      // Apply musical 16th-note swing to odd steps
      const stepPos = (ev.note.startTick / TICKS_PER_STEP) % 2;
      const swingOffsetTicks =
        Math.abs(stepPos - 1) < 0.05 ? project.swing * (TICKS_PER_STEP * 0.5) : 0;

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

        this.registerChokeAndVoice(ch, handle, noteTime);
        graph.triggerSidechainDuck(ch.mixerTrack, noteTime, ev.note.velocity / 127);

        if (liveMode) {
          const delayMs = Math.max(0, (noteTime - ctx.currentTime) * 1000);
          window.setTimeout(() => {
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
          out.push({ tick: absTick, channelId, note });
        }
      }
    }
  }

  private playMetronomeClick(ctx: BaseAudioContext, time: number, accent: boolean): void {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accent ? 1320 : 880, time);
    g.gain.setValueAtTime(accent ? 0.25 : 0.15, time);
    g.gain.exponentialRampToValueAtTime(0.0005, time + 0.032);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(time);
    osc.stop(time + 0.04);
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

    let startTick = 0;
    let endTick = 384;
    let mode: PlayMode = 'SONG';

    if (options.scope === 'PAT') {
      mode = 'PAT';
      const pat =
        project.patterns.find((p) => p.id === project.currentPatternId) ?? project.patterns[0];
      endTick = pat ? patternLengthTicks(pat) : 384;
    } else if (
      options.scope === 'LOOP' &&
      project.song.loopStart >= 0 &&
      project.song.loopEnd > project.song.loopStart
    ) {
      startTick = project.song.loopStart;
      endTick = project.song.loopEnd;
    } else {
      endTick = songLengthTicks(project.song);
    }

    const tailSec = 1.6; // allow reverb/delay tails to ring out cleanly
    const durationSec = Math.max(0.5, (endTick - startTick) * secPerTick + tailSec);
    const totalFrames = Math.ceil(durationSec * sampleRate);

    const offline = new OfflineAudioContext(2, totalFrames, sampleRate);
    const offlineGraph = buildMixerGraph(offline, project.mixer, project.tempo, false);

    // Preserve active voice maps cleanly for offline render
    const savedChokes = this.chokeVoices;
    const savedVoices = this.channelVoices;
    this.chokeVoices = new Map();
    this.channelVoices = new Map();

    try {
      const tickQuantum = 6;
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
          mode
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
