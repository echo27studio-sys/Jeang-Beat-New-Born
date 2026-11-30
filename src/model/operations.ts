import {
  Channel,
  Clip,
  CURRENT_FORMAT_VERSION,
  EffectSlot,
  EffectType,
  EFFECT_DEFINITIONS,
  Instrument,
  Mixer,
  Note,
  Pattern,
  Project,
  ROOT_PITCH,
  TICKS_PER_BAR,
  TICKS_PER_STEP,
  clampTempo,
  defaultInstrumentPitch,
  patternLengthTicks,
} from './types';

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
  return JSON.stringify(
    {
      ...project,
      formatVersion: CURRENT_FORMAT_VERSION,
      exportedAt: new Date().toISOString(),
      generator: 'Jeang-Beat 3.0 Web Studio',
    },
    null,
    2
  );
}

export function parseJbeat(raw: string): Project {
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid .jbeat JSON file.');
  }
  if (!Array.isArray(parsed.channels) || !Array.isArray(parsed.patterns)) {
    throw new Error('Missing channels or patterns in .jbeat project.');
  }
  // Ensure every note has a stable string ID and mixer/song exist
  const patterns: Pattern[] = parsed.patterns.map((p: any, idx: number) => {
    const notes: Record<number, Note[]> = {};
    if (p.notes && typeof p.notes === 'object') {
      for (const [cid, arr] of Object.entries(p.notes)) {
        if (Array.isArray(arr)) {
          notes[Number(cid)] = arr.map((n: any) => ({
            id: typeof n.id === 'string' ? n.id : createNoteId(),
            startTick: Number(n.startTick ?? 0),
            durationTicks: Math.max(6, Number(n.durationTicks ?? TICKS_PER_STEP)),
            pitch: Number(n.pitch ?? ROOT_PITCH),
            velocity: Math.max(1, Math.min(127, Number(n.velocity ?? 100))),
            pan: Number(n.pan ?? 0),
            finePitch: Number(n.finePitch ?? 0),
            slide: Boolean(n.slide),
          }));
        }
      }
    }
    return {
      id: Number(p.id ?? idx + 10),
      name: String(p.name ?? `Pattern ${idx + 1}`),
      color: Number(p.color ?? idx % 8),
      lengthSteps: Math.max(4, Number(p.lengthSteps ?? 16)),
      stepTicks: Number(p.stepTicks ?? TICKS_PER_STEP),
      notes,
    };
  });

  const clips: Clip[] = Array.isArray(parsed.song?.clips) ? parsed.song.clips : [
    {
      type: 'pattern',
      id: 20,
      trackId: 1,
      startTick: 0,
      lengthTicks: TICKS_PER_BAR * 4,
      patternId: patterns[0]?.id ?? 10,
      muted: false,
    },
  ];

  return {
    formatVersion: CURRENT_FORMAT_VERSION,
    name: String(parsed.name ?? 'Imported Beat'),
    tempo: clampTempo(Number(parsed.tempo ?? 140)),
    swing: Math.max(0, Math.min(0.75, Number(parsed.swing ?? 0))),
    scale: parsed.scale ?? { root: 0, scale: 'MINOR' },
    channels: parsed.channels,
    patterns,
    currentPatternId: Number(parsed.currentPatternId ?? patterns[0]?.id ?? 10),
    mixer: parsed.mixer,
    song: {
      tracks: parsed.song?.tracks ?? [],
      clips,
      loopStart: Number(parsed.song?.loopStart ?? -1),
      loopEnd: Number(parsed.song?.loopEnd ?? -1),
    },
    samples: Array.isArray(parsed.samples) ? parsed.samples : [],
    nextId: Math.max(200, Number(parsed.nextId ?? 200)),
  };
}
