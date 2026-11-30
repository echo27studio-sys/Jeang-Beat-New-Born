import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Pencil,
  Paintbrush,
  Scissors,
  Trash2,
  TrendingUp,
  ArrowUp,
  ArrowDown,
  Copy,
  AlignLeft,
  Eraser,
  Eye,
  Lock,
  SlidersHorizontal,
  ChevronDown,
} from 'lucide-react';
import {
  NOTE_NAMES,
  Note,
  SCALES,
  SNAP_OPTIONS,
  ScaleType,
  TICKS_PER_BEAT,
  TICKS_PER_STEP,
  channelColor,
  isBlackKey,
  isPitchInScale,
  midiToNoteName,
  patternLengthTicks,
} from '../model/types';
import {
  CHORD_STAMPS,
  chopNotes,
  createNoteId,
  floorTick,
  getActivePattern,
  quantizeTick,
  updatePatternNotes,
} from '../model/operations';
import { BrowserDragPayload, StudioStore } from '../store/useStudioStore';
import { audioEngine } from '../audio/audioEngine';

interface PianoRollProps {
  store: StudioStore;
}

type PianoTool = 'draw' | 'paint' | 'slice' | 'delete';
type RowSizePreset = 'S' | 'M' | 'L';

const HIGHEST_MIDI = 84; // C6
const LOWEST_MIDI = 24; // C1
const ROW_SIZE_HEIGHTS: Record<RowSizePreset, number> = {
  S: 22,
  M: 30,
  L: 38,
};

export const PianoRoll: React.FC<PianoRollProps> = ({ store }) => {
  const {
    project,
    commitProject,
    selectedChannelId,
    setSelectedChannelId,
    isPlaying,
    playheadTick,
    handleDropSoundOnChannelRack,
    showToast,
  } = store;

  const [tool, setTool] = useState<PianoTool>('draw');
  const [snapTicks, setSnapTicks] = useState<number>(TICKS_PER_STEP);
  const [slideMode, setSlideMode] = useState(false);
  const [showGhosts, setShowGhosts] = useState(true);
  const [scaleLock, setScaleLock] = useState(false);
  const [lastDurationTicks, setLastDurationTicks] = useState<number>(TICKS_PER_STEP);
  const [chordStampId, setChordStampId] = useState('SINGLE');
  const [pxPerTick, setPxPerTick] = useState(1.25);
  const [rowSize, setRowSize] = useState<RowSizePreset>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 'M' : 'S'
  );
  const [mobileToolsOpen, setMobileToolsOpen] = useState(false);
  const [laneProp, setLaneProp] = useState<'velocity' | 'pan'>('velocity');
  const [selectedNoteIds, setSelectedNoteIds] = useState<string[]>([]);
  const rowHeight = ROW_SIZE_HEIGHTS[rowSize];

  const noteScrollRef = useRef<HTMLDivElement | null>(null);
  const laneScrollRef = useRef<HTMLDivElement | null>(null);
  const syncingRef = useRef<'notes' | 'lane' | null>(null);
  const paintDragRef = useRef<{ lastKey: string | null } | null>(null);
  const laneSweepRef = useRef<{ prevX: number; prevNorm: number } | null>(null);
  const notesRef = useRef<Note[]>([]);

  const dragRef = useRef<{
    type: 'move' | 'resize';
    noteId: string;
    startX: number;
    startY: number;
    origTick: number;
    origPitch: number;
    origDur: number;
  } | null>(null);

  const pattern = getActivePattern(project);
  const channel =
    project.channels.find((c) => c.id === selectedChannelId) ?? project.channels[0];

  const midiRows = useMemo(() => {
    const arr: number[] = [];
    for (let m = HIGHEST_MIDI; m >= LOWEST_MIDI; m--) arr.push(m);
    return arr;
  }, []);

  // Scroll vertically toward active notes or C4/C2 on channel switch
  useEffect(() => {
    const el = noteScrollRef.current;
    if (!el || !pattern || !channel) return;
    const chNotes = pattern.notes[channel.id] ?? [];
    const targetMidi =
      chNotes.length > 0
        ? Math.round(chNotes.reduce((a, b) => a + b.pitch, 0) / chNotes.length)
        : channel.instrument.type === 'bass808'
          ? 38
          : 60;
    const targetRow = Math.max(0, HIGHEST_MIDI - targetMidi);
    el.scrollTop = Math.max(0, targetRow * rowHeight - el.clientHeight * 0.4);
  }, [channel?.id, rowHeight]);

  const ghostNotes = useMemo(() => {
    if (!pattern || !channel || !showGhosts) return [];
    const list: { id: string; startTick: number; durationTicks: number; pitch: number }[] = [];
    for (const ch of project.channels) {
      if (ch.id === channel.id) continue;
      const chNotes = pattern.notes[ch.id];
      if (!chNotes) continue;
      for (const n of chNotes) {
        list.push({
          id: `${ch.id}_${n.id}`,
          startTick: n.startTick,
          durationTicks: n.durationTicks,
          pitch: n.pitch,
        });
      }
    }
    return list;
  }, [channel, pattern, project.channels, showGhosts]);

  if (!pattern || !channel) return null;

  const totalTicks = patternLengthTicks(pattern);
  const gridWidth = Math.max(640, Math.round(totalTicks * pxPerTick));
  const notes = pattern.notes[channel.id] ?? [];
  notesRef.current = notes;
  const col = channelColor(channel.color);

  const snapPitchToScale = (midi: number): number => {
    const clamped = Math.max(LOWEST_MIDI, Math.min(HIGHEST_MIDI, midi));
    if (!scaleLock || isPitchInScale(clamped, project.scale)) return clamped;
    for (let d = 1; d <= 6; d++) {
      if (clamped + d <= HIGHEST_MIDI && isPitchInScale(clamped + d, project.scale)) {
        return clamped + d;
      }
      if (clamped - d >= LOWEST_MIDI && isPitchInScale(clamped - d, project.scale)) {
        return clamped - d;
      }
    }
    return clamped;
  };

  const syncFromNotes = () => {
    if (syncingRef.current === 'lane') return;
    if (noteScrollRef.current && laneScrollRef.current) {
      syncingRef.current = 'notes';
      laneScrollRef.current.scrollLeft = noteScrollRef.current.scrollLeft;
      requestAnimationFrame(() => {
        syncingRef.current = null;
      });
    }
  };

  const syncFromLane = () => {
    if (syncingRef.current === 'notes') return;
    if (noteScrollRef.current && laneScrollRef.current) {
      syncingRef.current = 'lane';
      noteScrollRef.current.scrollLeft = laneScrollRef.current.scrollLeft;
      requestAnimationFrame(() => {
        syncingRef.current = null;
      });
    }
  };

  const updateChannelNotes = (next: Note[], record = true) => {
    commitProject((p) => updatePatternNotes(p, pattern.id, channel.id, next), record);
  };

  const createNoteAtClientPos = (
    el: HTMLDivElement,
    clientX: number,
    clientY: number,
    isContinuousPaint = false
  ) => {
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, clientX - rect.left);
    const y = Math.max(0, clientY - rect.top);

    const rawTick = x / pxPerTick;
    const snappedTick = Math.max(
      0,
      Math.min(totalTicks - Math.max(6, snapTicks), floorTick(rawTick, snapTicks))
    );
    const rowIdx = Math.floor(y / rowHeight);
    const rawPitch = Math.max(LOWEST_MIDI, Math.min(HIGHEST_MIDI, HIGHEST_MIDI - rowIdx));
    const pitch = snapPitchToScale(rawPitch);

    if (tool === 'delete') return;

    const cellKey = `${snappedTick}:${pitch}`;
    if (isContinuousPaint && paintDragRef.current?.lastKey === cellKey) {
      return;
    }

    const currentNotes = notesRef.current;
    if (
      isContinuousPaint &&
      currentNotes.some(
        (n) => Math.abs(n.startTick - snappedTick) < 3 && n.pitch === pitch
      )
    ) {
      if (paintDragRef.current) paintDragRef.current.lastKey = cellKey;
      return;
    }

    const chord = CHORD_STAMPS.find((c) => c.id === chordStampId) ?? CHORD_STAMPS[0];
    const dur =
      tool === 'paint'
        ? Math.max(6, snapTicks)
        : Math.max(snapTicks, lastDurationTicks);
    const added: Note[] = chord.intervals.map((semi) => ({
      id: createNoteId(),
      startTick: snappedTick,
      durationTicks: Math.min(dur, Math.max(6, totalTicks - snappedTick)),
      pitch: Math.min(HIGHEST_MIDI, pitch + semi),
      velocity: 102,
      pan: 0,
      finePitch: 0,
      slide: slideMode,
    }));

    const nextNotes = [...currentNotes, ...added];
    notesRef.current = nextNotes;
    if (paintDragRef.current) paintDragRef.current.lastKey = cellKey;

    updateChannelNotes(nextNotes, !isContinuousPaint);
    setSelectedNoteIds(added.map((n) => n.id));
    audioEngine.triggerChannelLive(channel, pitch, 102);
  };

  const handleGridPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (tool === 'paint') {
      e.currentTarget.setPointerCapture(e.pointerId);
      paintDragRef.current = { lastKey: null };
      createNoteAtClientPos(e.currentTarget, e.clientX, e.clientY, true);
      return;
    }
    if (e.pointerType !== 'mouse') return;
    createNoteAtClientPos(e.currentTarget, e.clientX, e.clientY, false);
  };

  const handleGridPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!paintDragRef.current || tool !== 'paint') return;
    createNoteAtClientPos(e.currentTarget, e.clientX, e.clientY, true);
  };

  const handleGridPointerUp = () => {
    paintDragRef.current = null;
  };

  const handleGridClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (tool === 'paint') return;
    if ((e.nativeEvent as PointerEvent).pointerType === 'mouse') return;
    createNoteAtClientPos(e.currentTarget, e.clientX, e.clientY, false);
  };

  const handleNotePointerDown = (
    e: React.PointerEvent,
    note: Note,
    mode: 'move' | 'resize'
  ) => {
    e.stopPropagation();

    if (e.button === 2 || tool === 'delete') {
      e.preventDefault();
      updateChannelNotes(notes.filter((n) => n.id !== note.id));
      return;
    }

    if (tool === 'slice') {
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const relX = e.clientX - rect.left;
      const splitOffset = quantizeTick(relX / pxPerTick, Math.max(12, snapTicks));
      if (splitOffset > 6 && splitOffset < note.durationTicks - 6) {
        const left: Note = { ...note, durationTicks: splitOffset };
        const right: Note = {
          ...note,
          id: createNoteId(),
          startTick: note.startTick + splitOffset,
          durationTicks: note.durationTicks - splitOffset,
        };
        updateChannelNotes(
          notes.flatMap((n) => (n.id === note.id ? [left, right] : [n]))
        );
      }
      return;
    }

    setSelectedNoteIds([note.id]);
    setLastDurationTicks(note.durationTicks);
    if (!isPlaying) {
      audioEngine.triggerChannelLive(channel, note.pitch, note.velocity);
    }

    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = {
      type: mode,
      noteId: note.id,
      startX: e.clientX,
      startY: e.clientY,
      origTick: note.startTick,
      origPitch: note.pitch,
      origDur: note.durationTicks,
    };
  };

  const handleNotePointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    const deltaTicks = Math.round(dx / pxPerTick);

    if (drag.type === 'move') {
      const nextTick = Math.max(
        0,
        Math.min(totalTicks - 12, quantizeTick(drag.origTick + deltaTicks, snapTicks))
      );
      const nextPitch = snapPitchToScale(drag.origPitch - Math.round(dy / rowHeight));
      updateChannelNotes(
        notesRef.current.map((n) =>
          n.id === drag.noteId ? { ...n, startTick: nextTick, pitch: nextPitch } : n
        ),
        false
      );
    } else {
      const nextDur = Math.max(
        Math.max(6, snapTicks),
        quantizeTick(drag.origDur + deltaTicks, snapTicks)
      );
      setLastDurationTicks(nextDur);
      updateChannelNotes(
        notesRef.current.map((n) => (n.id === drag.noteId ? { ...n, durationTicks: nextDur } : n)),
        false
      );
    }
  };

  const handleNotePointerUp = () => {
    dragRef.current = null;
  };

  const handleChop = (divisions: 2 | 3 | 4) => {
    if (notes.length === 0) {
      showToast('Add or select notes first to chop rolls', 'info');
      return;
    }
    const chopped = chopNotes(notes, selectedNoteIds, divisions, true);
    updateChannelNotes(chopped);
    showToast(
      `Chopped ${selectedNoteIds.length > 0 ? 'selected' : 'all'} notes into ${
        divisions === 3 ? '3x Triplet' : `${divisions}x`
      } rolls`
    );
  };

  const sweepLaneAt = (
    el: HTMLDivElement,
    clientX: number,
    clientY: number,
    isStart: boolean
  ) => {
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
    const norm = Math.max(0.05, Math.min(1, 1 - (clientY - rect.top) / rect.height));
    const prev = isStart || !laneSweepRef.current ? { prevX: x, prevNorm: norm } : laneSweepRef.current;

    const minX = Math.min(prev.prevX, x) - 10;
    const maxX = Math.max(prev.prevX, x) + 10;
    const spanX = Math.abs(x - prev.prevX);

    let changed = false;
    const updated = notesRef.current.map((n) => {
      const noteX = n.startTick * pxPerTick + 4;
      if (noteX < minX || noteX > maxX) return n;
      const t = spanX > 1 ? Math.max(0, Math.min(1, (noteX - prev.prevX) / (x - prev.prevX))) : 1;
      const interpNorm = Math.max(0.05, Math.min(1, prev.prevNorm + (norm - prev.prevNorm) * t));
      changed = true;
      return laneProp === 'velocity'
        ? { ...n, velocity: Math.round(interpNorm * 127) }
        : { ...n, pan: Number((interpNorm * 2 - 1).toFixed(2)) };
    });

    laneSweepRef.current = { prevX: x, prevNorm: norm };
    if (changed) {
      notesRef.current = updated;
      updateChannelNotes(updated, false);
    }
  };

  const quantizeAll = () => {
    const grid = Math.max(TICKS_PER_STEP / 2, snapTicks);
    updateChannelNotes(
      notes.map((n) => ({
        ...n,
        startTick: Math.min(totalTicks - grid, quantizeTick(n.startTick, grid)),
      }))
    );
    showToast(`Quantized ${notes.length} notes to grid`);
  };

  const transposeAll = (semis: number) => {
    updateChannelNotes(
      notes.map((n) => ({
        ...n,
        pitch: Math.max(LOWEST_MIDI, Math.min(HIGHEST_MIDI, n.pitch + semis)),
      }))
    );
  };

  const duplicateNotes = () => {
    if (notes.length === 0) return;
    const maxEnd = Math.max(...notes.map((n) => n.startTick + n.durationTicks));
    const shift = Math.ceil(maxEnd / TICKS_PER_BEAT) * TICKS_PER_BEAT;
    const doubled = notes
      .filter((n) => n.startTick + shift < totalTicks)
      .map((n) => ({ ...n, id: createNoteId(), startTick: n.startTick + shift }));
    if (doubled.length === 0) {
      showToast('Increase pattern length in Pattern tab to duplicate further', 'info');
      return;
    }
    updateChannelNotes([...notes, ...doubled]);
    showToast(`Duplicated ${doubled.length} notes`);
  };

  const toggleSelectedSlide = () => {
    if (selectedNoteIds.length > 0) {
      updateChannelNotes(
        notes.map((n) =>
          selectedNoteIds.includes(n.id) ? { ...n, slide: !n.slide } : n
        )
      );
    }
    setSlideMode((s) => !s);
  };

  const playheadX = ((playheadTick % totalTicks) / totalTicks) * gridWidth;

  return (
    <div
      className="flex flex-col h-full bg-[#0F1115] overflow-hidden"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('application/x-jeangbeat-sound')) {
          e.preventDefault();
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        try {
          const raw = e.dataTransfer.getData('application/x-jeangbeat-sound');
          if (!raw) return;
          const payload = JSON.parse(raw) as BrowserDragPayload;
          handleDropSoundOnChannelRack(payload, channel.id);
        } catch {
          // ignore
        }
      }}
    >
      {/* Piano Roll Primary Toolbar */}
      <div className="h-11 md:h-10 px-2 md:px-3 bg-[#181B22] border-b border-[#2E3342] flex items-center justify-between gap-2 overflow-x-auto no-scrollbar shrink-0">
        <div className="flex items-center gap-1.5 md:gap-2 shrink-0">
          <select
            value={channel.id}
            aria-label="Piano Roll Channel"
            onChange={(e) => setSelectedChannelId(Number(e.target.value))}
            className="h-8 md:h-7 px-2 bg-[#0F1115] border border-[#2E3342] rounded text-xs font-semibold text-[#F2B33D] focus:outline-none focus:border-[#F2B33D] shrink-0"
          >
            {project.channels.map((ch) => (
              <option key={ch.id} value={ch.id}>
                {ch.name}
              </option>
            ))}
          </select>

          <div
            role="group"
            aria-label="Piano Roll tools"
            className="flex items-center bg-[#0F1115] border border-[#2E3342] rounded p-0.5 shrink-0"
          >
            {(
              [
                { id: 'draw', icon: Pencil, title: 'Draw / Move Notes' },
                { id: 'paint', icon: Paintbrush, title: 'Paint Notes' },
                { id: 'slice', icon: Scissors, title: 'Slice Notes' },
                { id: 'delete', icon: Trash2, title: 'Delete Notes (or Right-Click)' },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTool(t.id)}
                  title={t.title}
                  aria-label={t.title}
                  aria-pressed={tool === t.id}
                  className={`h-7 w-7 md:h-6 md:w-7 rounded-sm flex items-center justify-center transition-colors ${
                    tool === t.id
                      ? 'bg-[#F2B33D] text-[#1A1400]'
                      : 'text-[#9AA1B2] hover:text-[#E8EAF0]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                </button>
              );
            })}
          </div>

          <select
            value={snapTicks}
            aria-label="Grid Snap"
            onChange={(e) => setSnapTicks(Number(e.target.value))}
            title="Grid Snap"
            className="h-8 md:h-7 px-1.5 bg-[#0F1115] border border-[#2E3342] rounded font-mono text-xs text-[#E8EAF0] shrink-0"
          >
            {SNAP_OPTIONS.map((s) => (
              <option key={s.id} value={s.ticks}>
                {s.label}
              </option>
            ))}
          </select>

          {/* Pitch Row Height Selector (S / M / L) for touch & dense desktop editing */}
          <div
            role="group"
            aria-label="Pitch row size"
            className="flex items-center bg-[#0F1115] border border-[#2E3342] rounded p-0.5 shrink-0"
          >
            {(['S', 'M', 'L'] as const).map((sz) => (
              <button
                key={sz}
                type="button"
                onClick={() => setRowSize(sz)}
                aria-pressed={rowSize === sz}
                title={`Pitch row height: ${sz === 'S' ? 'Compact (22px)' : sz === 'M' ? 'Touch (30px)' : 'Large (38px)'}`}
                className={`h-7 md:h-6 px-1.5 rounded-sm text-[10px] font-mono font-bold transition-colors ${
                  rowSize === sz
                    ? 'bg-[#3DD6C6] text-[#081A18]'
                    : 'text-[#9AA1B2] hover:text-[#E8EAF0]'
                }`}
              >
                {sz}
              </button>
            ))}
          </div>

          {/* Mobile Secondary Tools Disclosure Button */}
          <button
            type="button"
            onClick={() => setMobileToolsOpen((open) => !open)}
            aria-expanded={mobileToolsOpen}
            aria-controls="pianoroll-mobile-tools"
            className={`md:hidden h-8 px-2 rounded border text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
              mobileToolsOpen
                ? 'bg-[#F2B33D]/20 border-[#F2B33D] text-[#F2B33D]'
                : 'bg-[#14171D] border-[#2E3342] text-[#E8EAF0]'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Tools</span>
            <ChevronDown
              className={`w-3 h-3 transition-transform ${mobileToolsOpen ? 'rotate-180' : ''}`}
            />
          </button>

          {/* Desktop-only Inline Secondary Controls (unchanged desktop layout) */}
          <div className="hidden md:flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={toggleSelectedSlide}
              aria-pressed={slideMode}
              title="Toggle FL Slide Note (808 Portamento Glide)"
              className={`h-7 px-2 rounded border text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
                slideMode
                  ? 'bg-[#3DD6C6]/20 border-[#3DD6C6] text-[#3DD6C6]'
                  : 'bg-[#14171D] border-[#2E3342] text-[#9AA1B2] hover:text-[#E8EAF0]'
              }`}
            >
              <TrendingUp className="w-3.5 h-3.5" />
              <span>Slide</span>
            </button>

            <select
              value={chordStampId}
              aria-label="Chord Stamp"
              onChange={(e) => setChordStampId(e.target.value)}
              title="Chord Stamp"
              className="h-7 px-1.5 bg-[#0F1115] border border-[#2E3342] rounded text-xs text-[#E8EAF0] shrink-0"
            >
              {CHORD_STAMPS.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>

            <div className="flex items-center gap-1 shrink-0">
              <select
                value={project.scale.root}
                aria-label="Scale Root Key"
                onChange={(e) =>
                  commitProject((p) => ({
                    ...p,
                    scale: { ...p.scale, root: Number(e.target.value) },
                  }))
                }
                title="Scale Root Key"
                className="h-7 px-1.5 bg-[#0F1115] border border-[#2E3342] rounded font-mono text-xs text-[#F2B33D]"
              >
                {NOTE_NAMES.map((n, idx) => (
                  <option key={n} value={idx}>
                    {n}
                  </option>
                ))}
              </select>
              <select
                value={project.scale.scale}
                aria-label="Scale Highlight"
                onChange={(e) =>
                  commitProject((p) => ({
                    ...p,
                    scale: { ...p.scale, scale: e.target.value as ScaleType },
                  }))
                }
                title="Scale Highlight"
                className="h-7 px-1.5 bg-[#0F1115] border border-[#2E3342] rounded text-xs text-[#E8EAF0]"
              >
                {Object.entries(SCALES).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setScaleLock((l) => !l)}
                aria-pressed={scaleLock}
                title="Scale Lock: snap new & moved notes to active scale"
                className={`h-7 px-2 rounded border text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
                  scaleLock
                    ? 'bg-[#F2B33D]/20 border-[#F2B33D] text-[#F2B33D]'
                    : 'bg-[#14171D] border-[#2E3342] text-[#9AA1B2] hover:text-[#E8EAF0]'
                }`}
              >
                <Lock className="w-3 h-3" />
                <span>Lock</span>
              </button>
              <button
                type="button"
                onClick={() => setShowGhosts((g) => !g)}
                aria-pressed={showGhosts}
                title="Toggle Ghost Notes from other channels (FL Alt+V)"
                className={`h-7 px-2 rounded border text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
                  showGhosts
                    ? 'bg-[#222632] border-[#5B8CFF]/60 text-[#E8EAF0]'
                    : 'bg-[#14171D] border-[#2E3342] text-[#9AA1B2] hover:text-[#E8EAF0]'
                }`}
              >
                <Eye className="w-3 h-3 text-[#5B8CFF]" />
                <span>Ghosts</span>
              </button>
            </div>
          </div>
        </div>

        {/* Desktop Musical Transform Actions & FL Alt+U Trap Roll Chopper */}
        <div className="hidden md:flex items-center gap-1 shrink-0">
          <div className="flex items-center bg-[#0F1115] border border-[#2E3342] rounded p-0.5 shrink-0">
            <span className="px-1.5 text-[10px] font-mono text-[#9AA1B2]">CHOP</span>
            {(
              [
                { div: 2, label: '2x' },
                { div: 3, label: '3xT' },
                { div: 4, label: '4x' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.div}
                type="button"
                onClick={() => handleChop(opt.div)}
                title={`Chop selected (or all) notes into ${opt.label} trap rolls with velocity ramp`}
                className="h-6 px-1.5 rounded-sm text-[11px] font-mono font-semibold text-[#F2B33D] hover:bg-[#222632] transition-colors"
              >
                {opt.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={quantizeAll}
            title="Quantize all notes to grid"
            className="h-7 px-2 rounded bg-[#14171D] hover:bg-[#222632] border border-[#2E3342] text-xs text-[#E8EAF0] flex items-center gap-1 whitespace-nowrap"
          >
            <AlignLeft className="w-3 h-3 text-[#F2B33D]" />
            <span>Quantize</span>
          </button>
          <button
            type="button"
            onClick={() => transposeAll(1)}
            title="Transpose up 1 semitone"
            className="h-7 px-1.5 rounded bg-[#14171D] hover:bg-[#222632] border border-[#2E3342] text-[11px] font-mono text-[#E8EAF0]"
          >
            +1
          </button>
          <button
            type="button"
            onClick={() => transposeAll(-1)}
            title="Transpose down 1 semitone"
            className="h-7 px-1.5 rounded bg-[#14171D] hover:bg-[#222632] border border-[#2E3342] text-[11px] font-mono text-[#E8EAF0]"
          >
            -1
          </button>
          <button
            type="button"
            onClick={() => transposeAll(12)}
            title="Transpose up 1 octave"
            className="h-7 px-1.5 rounded bg-[#14171D] hover:bg-[#222632] border border-[#2E3342] text-[11px] font-mono text-[#E8EAF0] flex items-center"
          >
            <ArrowUp className="w-3 h-3" />
            Oct
          </button>
          <button
            type="button"
            onClick={() => transposeAll(-12)}
            title="Transpose down 1 octave"
            className="h-7 px-1.5 rounded bg-[#14171D] hover:bg-[#222632] border border-[#2E3342] text-[11px] font-mono text-[#E8EAF0] flex items-center"
          >
            <ArrowDown className="w-3 h-3" />
            Oct
          </button>
          <button
            type="button"
            onClick={duplicateNotes}
            title="Duplicate melody phrase"
            aria-label="Duplicate melody phrase"
            className="h-7 w-7 rounded bg-[#14171D] hover:bg-[#222632] border border-[#2E3342] text-[#E8EAF0] flex items-center justify-center"
          >
            <Copy className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => updateChannelNotes([])}
            title="Clear all notes in this channel"
            aria-label="Clear all notes in this channel"
            className="h-7 w-7 rounded bg-[#14171D] hover:bg-[#222632] border border-[#2E3342] text-[#9AA1B2] hover:text-[#E5484D] flex items-center justify-center"
          >
            <Eraser className="w-3.5 h-3.5" />
          </button>
          <input
            type="range"
            min={0.7}
            max={2.4}
            step={0.1}
            value={pxPerTick}
            aria-label="Horizontal Zoom"
            onChange={(e) => setPxPerTick(Number(e.target.value))}
            title="Horizontal Zoom"
            className="w-16 jb-slider ml-1"
          />
        </div>
      </div>

      {/* Mobile Discoverable Secondary Toolbar Drawer */}
      {mobileToolsOpen && (
        <div
          id="pianoroll-mobile-tools"
          className="md:hidden px-2.5 py-2 bg-[#14171D] border-b border-[#2E3342] flex flex-wrap items-center gap-1.5 shrink-0"
        >
          <button
            type="button"
            onClick={toggleSelectedSlide}
            aria-pressed={slideMode}
            className={`h-8 px-2 rounded border text-xs font-medium flex items-center gap-1 ${
              slideMode
                ? 'bg-[#3DD6C6]/20 border-[#3DD6C6] text-[#3DD6C6]'
                : 'bg-[#181B22] border-[#2E3342] text-[#9AA1B2]'
            }`}
          >
            <TrendingUp className="w-3.5 h-3.5" />
            <span>Slide</span>
          </button>

          <select
            value={chordStampId}
            aria-label="Chord Stamp"
            onChange={(e) => setChordStampId(e.target.value)}
            className="h-8 px-1.5 bg-[#0F1115] border border-[#2E3342] rounded text-xs text-[#E8EAF0]"
          >
            {CHORD_STAMPS.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>

          <select
            value={project.scale.root}
            aria-label="Scale Root Key"
            onChange={(e) =>
              commitProject((p) => ({
                ...p,
                scale: { ...p.scale, root: Number(e.target.value) },
              }))
            }
            className="h-8 px-1.5 bg-[#0F1115] border border-[#2E3342] rounded font-mono text-xs text-[#F2B33D]"
          >
            {NOTE_NAMES.map((n, idx) => (
              <option key={n} value={idx}>
                {n}
              </option>
            ))}
          </select>

          <select
            value={project.scale.scale}
            aria-label="Scale Highlight"
            onChange={(e) =>
              commitProject((p) => ({
                ...p,
                scale: { ...p.scale, scale: e.target.value as ScaleType },
              }))
            }
            className="h-8 px-1.5 bg-[#0F1115] border border-[#2E3342] rounded text-xs text-[#E8EAF0]"
          >
            {Object.entries(SCALES).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setScaleLock((l) => !l)}
            aria-pressed={scaleLock}
            className={`h-8 px-2 rounded border text-xs font-medium flex items-center gap-1 ${
              scaleLock
                ? 'bg-[#F2B33D]/20 border-[#F2B33D] text-[#F2B33D]'
                : 'bg-[#181B22] border-[#2E3342] text-[#9AA1B2]'
            }`}
          >
            <Lock className="w-3 h-3" />
            <span>Lock</span>
          </button>

          <button
            type="button"
            onClick={() => setShowGhosts((g) => !g)}
            aria-pressed={showGhosts}
            className={`h-8 px-2 rounded border text-xs font-medium flex items-center gap-1 ${
              showGhosts
                ? 'bg-[#222632] border-[#5B8CFF]/60 text-[#E8EAF0]'
                : 'bg-[#181B22] border-[#2E3342] text-[#9AA1B2]'
            }`}
          >
            <Eye className="w-3 h-3 text-[#5B8CFF]" />
            <span>Ghosts</span>
          </button>

          <div className="flex items-center bg-[#0F1115] border border-[#2E3342] rounded p-0.5">
            <span className="px-1.5 text-[10px] font-mono text-[#9AA1B2]">CHOP</span>
            {(
              [
                { div: 2, label: '2x' },
                { div: 3, label: '3xT' },
                { div: 4, label: '4x' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.div}
                type="button"
                onClick={() => handleChop(opt.div)}
                className="h-7 px-2 rounded-sm text-[11px] font-mono font-semibold text-[#F2B33D] hover:bg-[#222632]"
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={quantizeAll}
            className="h-8 px-2 rounded bg-[#181B22] border border-[#2E3342] text-xs text-[#E8EAF0] flex items-center gap-1"
          >
            <AlignLeft className="w-3 h-3 text-[#F2B33D]" />
            <span>Quantize</span>
          </button>

          <button
            type="button"
            onClick={() => transposeAll(1)}
            className="h-8 px-2 rounded bg-[#181B22] border border-[#2E3342] text-xs font-mono text-[#E8EAF0]"
          >
            +1
          </button>
          <button
            type="button"
            onClick={() => transposeAll(-1)}
            className="h-8 px-2 rounded bg-[#181B22] border border-[#2E3342] text-xs font-mono text-[#E8EAF0]"
          >
            -1
          </button>
          <button
            type="button"
            onClick={() => transposeAll(12)}
            className="h-8 px-2 rounded bg-[#181B22] border border-[#2E3342] text-xs font-mono text-[#E8EAF0] flex items-center"
          >
            <ArrowUp className="w-3 h-3" />
            Oct
          </button>
          <button
            type="button"
            onClick={() => transposeAll(-12)}
            className="h-8 px-2 rounded bg-[#181B22] border border-[#2E3342] text-xs font-mono text-[#E8EAF0] flex items-center"
          >
            <ArrowDown className="w-3 h-3" />
            Oct
          </button>
          <button
            type="button"
            onClick={duplicateNotes}
            className="h-8 px-2 rounded bg-[#181B22] border border-[#2E3342] text-xs text-[#E8EAF0] flex items-center gap-1"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>Dup</span>
          </button>
          <button
            type="button"
            onClick={() => updateChannelNotes([])}
            className="h-8 px-2 rounded bg-[#181B22] border border-[#2E3342] text-xs text-[#E5484D] flex items-center gap-1"
          >
            <Eraser className="w-3.5 h-3.5" />
            <span>Clear</span>
          </button>
          <label className="flex items-center gap-1.5 text-[11px] font-mono text-[#9AA1B2] ml-auto">
            <span>Zoom</span>
            <input
              type="range"
              min={0.7}
              max={2.4}
              step={0.1}
              value={pxPerTick}
              aria-label="Horizontal Zoom"
              onChange={(e) => setPxPerTick(Number(e.target.value))}
              className="w-20 jb-slider"
            />
          </label>
        </div>
      )}

      {/* Main Scrollable Piano Keyboard + Note Grid */}
      <div
        ref={noteScrollRef}
        onScroll={syncFromNotes}
        className="flex-1 overflow-auto [scrollbar-gutter:stable] relative"
      >
        <div className="min-w-full w-max relative">
          {/* Sticky Bar / Beat Ruler */}
          <div className="sticky top-0 z-30 h-6 bg-[#14171D] border-b border-[#2E3342] flex">
            <div className="w-[52px] md:w-[64px] shrink-0 sticky left-0 z-40 bg-[#14171D] border-r border-[#2E3342] flex items-center justify-center text-[10px] font-mono text-[#9AA1B2]">
              KEYS
            </div>
            <div style={{ width: gridWidth }} className="relative overflow-hidden shrink-0">
              {Array.from({ length: Math.ceil(totalTicks / TICKS_PER_BEAT) }).map((_, beat) => (
                <div
                  key={beat}
                  style={{ left: beat * TICKS_PER_BEAT * pxPerTick }}
                  className="absolute top-0 bottom-0 border-l border-[#353B4C] pl-1 flex items-center text-[10px] font-mono tabular-nums text-[#9AA1B2]"
                >
                  {beat % 4 === 0 ? `Bar ${Math.floor(beat / 4) + 1}` : `${(beat % 4) + 1}`}
                </div>
              ))}
              {(isPlaying || playheadTick > 0) && (
                <div
                  className={`absolute top-0 bottom-0 w-0.5 ${
                    isPlaying ? 'bg-[#F2B33D]' : 'bg-[#F2B33D]/70'
                  }`}
                  style={{ left: playheadX }}
                />
              )}
            </div>
          </div>

          {/* Keys + Grid Canvas */}
          <div className="flex relative">
            {/* Left Sticky Vertical Piano Keys */}
            <div className="w-[52px] md:w-[64px] sticky left-0 z-20 shrink-0 border-r border-[#2E3342] bg-[#14171D]">
              {midiRows.map((midi) => {
                const black = isBlackKey(midi);
                const inScale = isPitchInScale(midi, project.scale);
                const isC = midi % 12 === 0;
                return (
                  <button
                    key={midi}
                    type="button"
                    aria-label={`Audition ${midiToNoteName(midi)}`}
                    onPointerDown={() => audioEngine.triggerChannelLive(channel, midi, 104)}
                    style={{ height: rowHeight }}
                    className={`w-full px-1 md:px-1.5 border-b border-[#222632] flex items-center justify-between text-[10px] font-mono transition-colors ${
                      black
                        ? 'bg-[#111319] text-[#9AA1B2] hover:bg-[#222632]'
                        : 'bg-[#1D212C] text-[#E8EAF0] hover:bg-[#2A3040]'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        inScale ? 'bg-[#F2B33D]/70' : 'bg-transparent'
                      }`}
                    />
                    <span className={isC ? 'font-bold text-[#F2B33D]' : ''}>
                      {isC || !black || rowHeight >= 30 ? midiToNoteName(midi) : ''}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Interactive Note Grid */}
            <div
              onPointerDown={handleGridPointerDown}
              onPointerMove={handleGridPointerMove}
              onPointerUp={handleGridPointerUp}
              onPointerCancel={handleGridPointerUp}
              onClick={handleGridClick}
              onContextMenu={(e) => e.preventDefault()}
              style={{
                width: gridWidth,
                height: midiRows.length * rowHeight,
              }}
              className={`relative cursor-crosshair shrink-0 ${tool === 'paint' ? 'touch-none' : ''}`}
            >
              {midiRows.map((midi, idx) => {
                const black = isBlackKey(midi);
                const inScale = isPitchInScale(midi, project.scale);
                return (
                  <div
                    key={midi}
                    style={{ top: idx * rowHeight, height: rowHeight }}
                    className={`absolute inset-x-0 border-b border-[#1E222E] pointer-events-none ${
                      inScale
                        ? black
                          ? 'bg-[#161A24]'
                          : 'bg-[#1A1F2B]'
                        : 'bg-[#0F1115]'
                    }`}
                  />
                );
              })}

              {Array.from({ length: Math.ceil(totalTicks / TICKS_PER_STEP) }).map((_, step) => {
                const tick = step * TICKS_PER_STEP;
                const isBar = tick % (TICKS_PER_BEAT * 4) === 0;
                const isBeat = tick % TICKS_PER_BEAT === 0;
                return (
                  <div
                    key={step}
                    style={{ left: tick * pxPerTick }}
                    className={`absolute top-0 bottom-0 pointer-events-none border-l ${
                      isBar
                        ? 'border-[#4A5268]'
                        : isBeat
                          ? 'border-[#2E3342]'
                          : 'border-[#1C202B]'
                    }`}
                  />
                );
              })}

              {/* Ghost Notes from other channels (FL Alt+V) */}
              {showGhosts &&
                ghostNotes.map((gn) => {
                  const rowIdx = HIGHEST_MIDI - gn.pitch;
                  if (rowIdx < 0 || rowIdx >= midiRows.length) return null;
                  const left = gn.startTick * pxPerTick;
                  const width = Math.max(8, gn.durationTicks * pxPerTick);
                  const top = rowIdx * rowHeight + 3;
                  return (
                    <div
                      key={gn.id}
                      style={{
                        left,
                        top,
                        width,
                        height: Math.max(8, rowHeight - 6),
                      }}
                      className="absolute rounded-xs bg-[#8F9AB5]/20 border border-[#B2BCD6]/25 pointer-events-none"
                    />
                  );
                })}

              {notes.map((note) => {
                const rowIdx = HIGHEST_MIDI - note.pitch;
                if (rowIdx < 0 || rowIdx >= midiRows.length) return null;
                const left = note.startTick * pxPerTick;
                const width = Math.max(18, note.durationTicks * pxPerTick);
                const top = rowIdx * rowHeight + 1;
                const isSel = selectedNoteIds.includes(note.id);
                const handleWidthClass = width >= 36 ? 'w-5 md:w-2.5' : 'w-3 md:w-2';

                return (
                  <div
                    key={note.id}
                    onPointerDown={(e) => handleNotePointerDown(e, note, 'move')}
                    onPointerMove={handleNotePointerMove}
                    onPointerUp={handleNotePointerUp}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      updateChannelNotes(notes.filter((n) => n.id !== note.id));
                    }}
                    style={{
                      left,
                      top,
                      width,
                      height: rowHeight - 2,
                      backgroundColor: col,
                      opacity: 0.55 + (note.velocity / 127) * 0.45,
                    }}
                    className={`absolute rounded-xs flex items-center justify-between pl-1 text-[10px] md:text-[9px] font-mono font-bold text-[#14110A] cursor-grab active:cursor-grabbing select-none touch-none ${
                      isSel ? 'ring-1 ring-white shadow-md' : 'border border-black/30'
                    }`}
                  >
                    <span className="truncate pointer-events-none flex items-center gap-0.5">
                      {note.slide && <TrendingUp className="w-2.5 h-2.5 shrink-0" />}
                      {width > 28 && midiToNoteName(note.pitch)}
                    </span>
                    <div
                      onPointerDown={(e) => handleNotePointerDown(e, note, 'resize')}
                      title="Drag to resize note duration"
                      className={`${handleWidthClass} h-full cursor-ew-resize shrink-0 hover:bg-white/40 active:bg-white/50 rounded-r-xs flex items-center justify-center`}
                    >
                      <span className="w-0.5 h-2.5 rounded-full bg-black/35 md:opacity-0 md:group-hover:opacity-100 pointer-events-none" />
                    </div>
                  </div>
                );
              })}

              {(isPlaying || playheadTick > 0) && (
                <div
                  className={`absolute top-0 bottom-0 w-0.5 pointer-events-none z-20 ${
                    isPlaying ? 'bg-white' : 'bg-[#F2B33D]/80'
                  }`}
                  style={{ left: playheadX }}
                />
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Scroll-Synced Bottom Property Lane: Note Velocity & Pan */}
      <div className="h-20 md:h-24 bg-[#14171D] border-t border-[#2E3342] flex shrink-0 overflow-hidden">
        <div
          ref={laneScrollRef}
          onScroll={syncFromLane}
          className="flex-1 overflow-x-auto overflow-y-hidden [scrollbar-gutter:stable] flex"
        >
          <div className="min-w-full w-max h-full flex">
          {/* Sticky Bar / Beat Ruler alignment + Bottom Lane Left Gutter */}
            <div className="sticky left-0 z-10 w-[52px] md:w-[64px] shrink-0 bg-[#14171D] border-r border-[#2E3342] p-1 flex flex-col justify-center gap-1">
              <button
                onClick={() => setLaneProp('velocity')}
                className={`text-[10px] font-medium px-1 py-0.5 rounded text-center ${
                  laneProp === 'velocity' ? 'bg-[#F2B33D] text-[#1A1400] font-bold' : 'text-[#9AA1B2]'
                }`}
              >
                Vel
              </button>
              <button
                onClick={() => setLaneProp('pan')}
                className={`text-[10px] font-medium px-1 py-0.5 rounded text-center ${
                  laneProp === 'pan' ? 'bg-[#3DD6C6] text-[#081A18] font-bold' : 'text-[#9AA1B2]'
                }`}
              >
                Pan
              </button>
            </div>

            <div
              style={{ width: gridWidth }}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                sweepLaneAt(e.currentTarget, e.clientX, e.clientY, true);
              }}
              onPointerMove={(e) => {
                if (laneSweepRef.current) {
                  sweepLaneAt(e.currentTarget, e.clientX, e.clientY, false);
                }
              }}
              onPointerUp={() => {
                laneSweepRef.current = null;
              }}
              onPointerCancel={() => {
                laneSweepRef.current = null;
              }}
              title="Drag horizontally across lane to sweep-paint velocity or pan ramps"
              className="h-full relative shrink-0 cursor-crosshair touch-none select-none"
            >
              {laneProp === 'pan' && (
                <div className="absolute inset-x-0 top-1/2 h-px bg-[#2E3342] pointer-events-none" />
              )}
              {notes.map((n) => {
                const x = n.startTick * pxPerTick + 4;
                const valNorm = laneProp === 'velocity' ? n.velocity / 127 : (n.pan + 1) / 2;
                return (
                  <div
                    key={n.id}
                    style={{ left: x }}
                    className="absolute bottom-0 top-0 w-4 -ml-2 flex items-end justify-center pointer-events-none"
                  >
                    <div
                      className="w-1.5 rounded-t-xs"
                      style={{
                        height: `${Math.max(8, Math.round(valNorm * 88))}%`,
                        backgroundColor: col,
                      }}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
