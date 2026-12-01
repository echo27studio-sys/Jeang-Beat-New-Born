import React, { useEffect, useRef, useState } from 'react';
import {
  Pencil,
  Scissors,
  Trash2,
  VolumeX,
  CopyPlus,
  Copy,
  Repeat,
  Plus,
  Music2,
  Sliders,
  AudioWaveform,
  Layers,
  X,
  ZoomIn,
  ZoomOut,
  Maximize2,
  MoreVertical,
  ArrowUp,
  ArrowDown,
  GripVertical,
  Check,
  FolderPlus,
} from 'lucide-react';
import {
  AutoPoint,
  Clip,
  JB_COLORS,
  MIXER_INSERTS,
  TICKS_PER_BAR,
  TICKS_PER_BEAT,
  channelColor,
  patternLengthTicks,
  songLengthTicks,
} from '../model/types';
import {
  floorTick,
  makeClipUnique,
  quantizeTick,
  resolveAudioClipMixerTrack,
  sliceAudioPeaksForClip,
  sliceClipAtTick,
} from '../model/operations';
import { extractDroppedAudioItems } from '../model/audioDropUtils';
import { BrowserDragPayload, StudioStore } from '../store/useStudioStore';
import { useModalFocus } from './ui/useModalFocus';

interface PlaylistProps {
  store: StudioStore;
}

type PlaylistTool = 'draw' | 'slice' | 'delete' | 'mute';
type TrackHeightPreset = 'S' | 'M' | 'L';

const TRACK_HEIGHTS: Record<TrackHeightPreset, number> = {
  S: 42,
  M: 58,
  L: 84,
};

const MIN_PX_PER_BAR = 28;
const MAX_PX_PER_BAR = 480;

export const Playlist: React.FC<PlaylistProps> = ({ store }) => {
  const {
    project,
    commitProject,
    isPlaying,
    playMode,
    setPlayMode,
    playheadTick,
    seekTo,
    setActiveView,
    selectedPlaylistTrackId,
    setSelectedPlaylistTrackId,
    handleDropSoundOnPlaylist,
    dropFolderSamplesOnPlaylist,
    dropExternalFilesOnPlaylist,
    deletePattern,
    renamePattern,
    addPlaylistTrack,
    renamePlaylistTrack,
    recolorPlaylistTrack,
    setPlaylistTrackMixerTrack,
    setAudioClipMixerTrack,
    movePlaylistTrack,
    reorderPlaylistTrack,
    deletePlaylistTrack,
    duplicatePlaylistClip,
    showToast,
  } = store;

  const [tool, setTool] = useState<PlaylistTool>('draw');
  const [snapTicks, setSnapTicks] = useState<number>(TICKS_PER_BAR);
  const [pxPerBar, setPxPerBar] = useState(112);
  const [trackSize, setTrackSize] = useState<TrackHeightPreset>('M');
  const [selectedClipId, setSelectedClipId] = useState<number | null>(
    project.song.clips[0]?.id ?? null
  );
  const [pickerPatternId, setPickerPatternId] = useState<number>(project.currentPatternId);
  const [pickerOpenMobile, setPickerOpenMobile] = useState(false);

  // Drag states
  const [dragOverTrackId, setDragOverTrackId] = useState<number | null>(null);
  const [dragReorderTargetId, setDragReorderTargetId] = useState<number | null>(null);
  const [externalDragOver, setExternalDragOver] = useState(false);

  // Inline editing & Track Options sheet states
  const [editingTrackId, setEditingTrackId] = useState<number | null>(null);
  const [trackNameDraft, setTrackNameDraft] = useState('');
  const [openTrackMenuId, setOpenTrackMenuId] = useState<number | null>(null);
  const [renamingPatId, setRenamingPatId] = useState<number | null>(null);
  const [patNameDraft, setPatNameDraft] = useState('');

  const timelineScrollRef = useRef<HTMLDivElement | null>(null);
  const trackModalRef = useRef<HTMLDivElement | null>(null);
  const externalDragCounterRef = useRef(0);

  const clipDragRef = useRef<{
    mode: 'move' | 'resize';
    clipId: number;
    startX: number;
    startY: number;
    origTick: number;
    origTrackIdx: number;
    origLen: number;
  } | null>(null);

  const rowH = TRACK_HEIGHTS[trackSize];
  const pxPerTick = pxPerBar / TICKS_PER_BAR;
  const totalBars = Math.max(16, Math.ceil(songLengthTicks(project.song) / TICKS_PER_BAR) + 4);
  const timelineWidth = totalBars * pxPerBar;

  const selectedClip = project.song.clips.find((c) => c.id === selectedClipId) ?? null;
  const activePickerPattern =
    project.patterns.find((p) => p.id === pickerPatternId) ?? project.patterns[0] ?? null;

  // Keep selected clip & Ctrl/Cmd+D duplicate shortcut active
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd' && selectedClipId !== null) {
        e.preventDefault();
        const nextId = duplicatePlaylistClip(selectedClipId);
        if (nextId !== null) setSelectedClipId(nextId);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [duplicatePlaylistClip, selectedClipId]);

  // Ctrl/Cmd + Scroll Wheel smooth zoom on timeline
  useEffect(() => {
    const el = timelineScrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      setPxPerBar((prev) =>
        Math.round(Math.max(MIN_PX_PER_BAR, Math.min(MAX_PX_PER_BAR, prev * factor)))
      );
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const handleFitZoom = () => {
    const el = timelineScrollRef.current;
    if (!el) return;
    const headerW = window.innerWidth < 768 ? 132 : 188;
    const availW = Math.max(240, el.clientWidth - headerW - 16);
    const usedBars = Math.max(8, Math.ceil(songLengthTicks(project.song) / TICKS_PER_BAR) + 1);
    const next = Math.round(
      Math.max(MIN_PX_PER_BAR, Math.min(MAX_PX_PER_BAR, availW / usedBars))
    );
    setPxPerBar(next);
    el.scrollLeft = 0;
  };

  const stepZoom = (dir: -1 | 1) => {
    setPxPerBar((prev) => {
      const next = dir > 0 ? prev * 1.3 : prev / 1.3;
      return Math.round(Math.max(MIN_PX_PER_BAR, Math.min(MAX_PX_PER_BAR, next)));
    });
  };

  const updateClips = (updater: (clips: Clip[]) => Clip[], record = true) => {
    commitProject(
      (prev) => ({
        ...prev,
        song: { ...prev.song, clips: updater(prev.song.clips) },
      }),
      record
    );
  };

  const placeClipAtClientPos = (
    el: HTMLDivElement,
    clientX: number,
    trackId: number
  ) => {
    if (tool !== 'draw') return;
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left;
    const snapped = floorTick(x / pxPerTick, snapTicks);
    const pat = activePickerPattern;
    if (!pat) return;

    const newId = project.nextId;
    commitProject((prev) => ({
      ...prev,
      nextId: prev.nextId + 1,
      song: {
        ...prev.song,
        clips: [
          ...prev.song.clips,
          {
            type: 'pattern',
            id: newId,
            trackId,
            startTick: snapped,
            lengthTicks: patternLengthTicks(pat),
            patternId: pat.id,
            muted: false,
          },
        ],
      },
    }));
    setSelectedPlaylistTrackId(trackId);
    setSelectedClipId(newId);
  };

  const handleTrackLanePointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    trackId: number
  ) => {
    if (e.target !== e.currentTarget) return;
    if (e.pointerType !== 'mouse') return;
    placeClipAtClientPos(e.currentTarget, e.clientX, trackId);
  };

  const handleTrackLaneClick = (
    e: React.MouseEvent<HTMLDivElement>,
    trackId: number
  ) => {
    if (e.target !== e.currentTarget) return;
    if ((e.nativeEvent as PointerEvent).pointerType === 'mouse') return;
    placeClipAtClientPos(e.currentTarget, e.clientX, trackId);
  };

  const handleClipPointerDown = (
    e: React.PointerEvent,
    clip: Clip,
    mode: 'move' | 'resize'
  ) => {
    e.stopPropagation();
    setSelectedClipId(clip.id);
    setSelectedPlaylistTrackId(clip.trackId);

    if (e.button === 2 || tool === 'delete') {
      e.preventDefault();
      updateClips((list) => list.filter((c) => c.id !== clip.id));
      return;
    }

    if (tool === 'mute') {
      updateClips((list) =>
        list.map((c) => (c.id === clip.id ? { ...c, muted: !c.muted } : c))
      );
      return;
    }

    if (tool === 'slice') {
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const relTicks = quantizeTick(
        (e.clientX - rect.left) / pxPerTick,
        Math.max(TICKS_PER_BEAT / 4, snapTicks)
      );
      if (relTicks > 0 && relTicks < clip.lengthTicks) {
        const rightId = project.nextId;
        commitProject((prev) => ({
          ...prev,
          nextId: prev.nextId + 1,
          song: {
            ...prev.song,
            clips: prev.song.clips.flatMap((c) => {
              if (c.id !== clip.id) return [c];
              const sampleDur =
                c.type === 'audio'
                  ? prev.samples.find((s) => s.id === c.sampleId)?.durationSec
                  : undefined;
              const sliced = sliceClipAtTick(c, relTicks, prev.tempo, rightId, sampleDur);
              return sliced ?? [c];
            }),
          },
        }));
      }
      return;
    }

    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const trackIdx = project.song.tracks.findIndex((t) => t.id === clip.trackId);
    clipDragRef.current = {
      mode,
      clipId: clip.id,
      startX: e.clientX,
      startY: e.clientY,
      origTick: clip.startTick,
      origTrackIdx: Math.max(0, trackIdx),
      origLen: clip.lengthTicks,
    };
  };

  const handleClipPointerMove = (e: React.PointerEvent) => {
    const drag = clipDragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    const dTicks = dx / pxPerTick;

    if (drag.mode === 'move') {
      const nextTick = Math.max(0, quantizeTick(drag.origTick + dTicks, snapTicks));
      const nextTrackIdx = Math.max(
        0,
        Math.min(project.song.tracks.length - 1, drag.origTrackIdx + Math.round(dy / rowH))
      );
      const nextTrackId = project.song.tracks[nextTrackIdx].id;
      updateClips(
        (list) =>
          list.map((c) =>
            c.id === drag.clipId
              ? { ...c, startTick: nextTick, trackId: nextTrackId }
              : c
          ),
        false
      );
    } else {
      const nextLen = Math.max(
        TICKS_PER_BEAT / 4,
        quantizeTick(drag.origLen + dTicks, snapTicks)
      );
      updateClips(
        (list) =>
          list.map((c) => (c.id === drag.clipId ? { ...c, lengthTicks: nextLen } : c)),
        false
      );
    }
  };

  const handleClipPointerUp = () => {
    clipDragRef.current = null;
  };

  const addAutomationClip = (trackIdx: number, trackName: string) => {
    const targetTrackId =
      selectedPlaylistTrackId ??
      project.song.tracks[project.song.tracks.length - 1]?.id ??
      project.song.tracks[0]?.id ??
      1;
    const newId = project.nextId;
    commitProject((prev) => ({
      ...prev,
      nextId: prev.nextId + 1,
      song: {
        ...prev.song,
        clips: [
          ...prev.song.clips,
          {
            type: 'automation',
            id: newId,
            trackId: targetTrackId,
            startTick: 0,
            lengthTicks: 4 * TICKS_PER_BAR,
            name: `${trackName} Volume`,
            target: { type: 'mixer_volume', track: trackIdx },
            points: [
              { tick: 0, value: 0.35 },
              { tick: 2 * TICKS_PER_BAR, value: 0.8 },
              { tick: 4 * TICKS_PER_BAR, value: 0.8 },
            ],
            color: 4,
            muted: false,
          },
        ],
      },
    }));
    setSelectedClipId(newId);
    setPickerOpenMobile(false);
    showToast(`Added automation clip for ${trackName} Volume`);
  };

  const updateAutomationPoints = (clipId: number, points: AutoPoint[]) => {
    const sorted = [...points].sort((a, b) => a.tick - b.tick);
    updateClips(
      (list) =>
        list.map((c) =>
          c.id === clipId && c.type === 'automation' ? { ...c, points: sorted } : c
        ),
      false
    );
  };

  const toggleLoopRegion = () => {
    if (project.song.loopStart >= 0 && project.song.loopEnd > project.song.loopStart) {
      commitProject((p) => ({
        ...p,
        song: { ...p.song, loopStart: -1, loopEnd: -1 },
      }));
      showToast('Cleared song loop region', 'info');
    } else {
      commitProject((p) => ({
        ...p,
        song: { ...p.song, loopStart: 0, loopEnd: 8 * TICKS_PER_BAR },
      }));
      showToast('Loop region set: Bars 1–8');
    }
  };

  const handleRulerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const tick = floorTick(x / pxPerTick, TICKS_PER_BEAT);
    if (playMode !== 'SONG') setPlayMode('SONG');
    seekTo(tick);
  };

  // Drag type helpers for Playlist
  const isPlaylistClipDrag = (dt: DataTransfer) =>
    dt.types.includes('application/x-jeangbeat-sound') ||
    dt.types.includes('application/x-jeangbeat-folder') ||
    (dt.types.includes('Files') && !dt.types.includes('application/x-jeangbeat-track'));

  const isExternalFileDrag = (dt: DataTransfer) =>
    dt.types.includes('Files') &&
    !dt.types.includes('application/x-jeangbeat-sound') &&
    !dt.types.includes('application/x-jeangbeat-folder') &&
    !dt.types.includes('application/x-jeangbeat-track');

  const handleLaneDrop = (e: React.DragEvent<HTMLDivElement>, trackId: number) => {
    if (!isPlaylistClipDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    setDragOverTrackId(null);
    externalDragCounterRef.current = 0;
    setExternalDragOver(false);

    const rect = e.currentTarget.getBoundingClientRect();
    const tick = floorTick((e.clientX - rect.left) / pxPerTick, snapTicks);
    setSelectedPlaylistTrackId(trackId);

    // 1. Sound Browser single item
    const soundRaw = e.dataTransfer.getData('application/x-jeangbeat-sound');
    if (soundRaw) {
      try {
        const payload = JSON.parse(soundRaw) as BrowserDragPayload;
        handleDropSoundOnPlaylist(payload, trackId, tick);
      } catch {
        // ignore invalid payload
      }
      return;
    }

    // 2. Sound Browser Sound Pack folder
    const folderRaw = e.dataTransfer.getData('application/x-jeangbeat-folder');
    if (folderRaw) {
      try {
        const parsed = JSON.parse(folderRaw) as {
          folderPath: string;
          name: string;
          sampleIds: string[];
        };
        if (parsed.sampleIds && parsed.sampleIds.length > 0) {
          dropFolderSamplesOnPlaylist(parsed.sampleIds, trackId, tick);
        }
      } catch {
        // ignore invalid folder payload
      }
      return;
    }

    // 3. External OS files or Sound Pack folders dropped straight onto Playlist
    if (isExternalFileDrag(e.dataTransfer)) {
      void extractDroppedAudioItems(e.dataTransfer).then((items) => {
        if (items.length > 0) {
          void dropExternalFilesOnPlaylist(items, trackId, tick);
        }
      });
    }
  };

  const commitInlineTrackRename = (trackId: number) => {
    if (trackNameDraft.trim()) {
      renamePlaylistTrack(trackId, trackNameDraft.trim());
    }
    setEditingTrackId(null);
  };

  const commitInlinePatternRename = (patId: number) => {
    if (patNameDraft.trim()) {
      renamePattern(patId, patNameDraft.trim());
    }
    setRenamingPatId(null);
  };

  const activeMenuTrack =
    openTrackMenuId !== null
      ? project.song.tracks.find((t) => t.id === openTrackMenuId) ?? null
      : null;

  useModalFocus(Boolean(activeMenuTrack), trackModalRef, () => setOpenTrackMenuId(null));

  const formatMixerInsertShort = (idx: number) =>
    idx === 0 ? 'Mst' : `I${String(idx).padStart(2, '0')}`;

  const getMixerTrackLabel = (idx: number) => {
    if (idx === 0) return 'Master';
    const mt = project.mixer.tracks.find((t) => t.index === idx);
    const suffix = mt && mt.name !== `Insert ${idx}` ? ` · ${mt.name}` : '';
    return `Ins ${String(idx).padStart(2, '0')}${suffix}`;
  };

  const pickerContent = (
    <div className="flex flex-col h-full bg-[#14171D]">
      <div className="h-11 lg:h-10 px-3 border-b border-[#2E3342] flex items-center justify-between shrink-0">
        <span className="text-xs font-semibold text-[#E8EAF0]">Clip Picker</span>
        <div className="flex items-center gap-2">
          <span className="text-[10px] font-mono text-[#9AA1B2]">
            {project.patterns.length} PAT
          </span>
          <button
            onClick={() => setPickerOpenMobile(false)}
            className="lg:hidden w-7 h-7 rounded flex items-center justify-center text-[#9AA1B2] hover:text-[#E8EAF0]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2.5 pb-safe space-y-4">
        <div className="space-y-1">
          <div className="px-1 text-[10px] font-medium text-[#9AA1B2]">
            Patterns (Tap to Draw)
          </div>
          {project.patterns.map((pat) => {
            const active = activePickerPattern?.id === pat.id;
            const col = channelColor(pat.color);
            const isRenaming = renamingPatId === pat.id;
            return (
              <div
                key={pat.id}
                className={`group w-full px-2 py-1.5 rounded border flex items-center justify-between gap-1 transition-colors ${
                  active
                    ? 'bg-[#222632] border-[#F2B33D] text-[#E8EAF0]'
                    : 'bg-[#181B22] border-[#262A36] text-[#9AA1B2] hover:text-[#E8EAF0]'
                }`}
              >
                {isRenaming ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      commitInlinePatternRename(pat.id);
                    }}
                    className="flex-1 flex items-center gap-1 min-w-0"
                  >
                    <input
                      type="text"
                      autoFocus
                      value={patNameDraft}
                      onChange={(e) => setPatNameDraft(e.target.value)}
                      onBlur={() => commitInlinePatternRename(pat.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.stopPropagation();
                          setRenamingPatId(null);
                        }
                      }}
                      className="flex-1 min-w-0 h-6 px-1.5 bg-[#0F1115] border border-[#F2B33D] rounded text-xs text-[#E8EAF0] focus:outline-none"
                    />
                    <button
                      type="submit"
                      onMouseDown={(e) => e.preventDefault()}
                      className="h-6 w-6 rounded bg-[#F2B33D] text-[#1A1400] flex items-center justify-center shrink-0"
                    >
                      <Check className="w-3 h-3" />
                    </button>
                  </form>
                ) : (
                  <>
                    <button
                      onClick={() => {
                        setPickerPatternId(pat.id);
                        commitProject((p) => ({ ...p, currentPatternId: pat.id }), false);
                        setPickerOpenMobile(false);
                      }}
                      onDoubleClick={() => {
                        commitProject((p) => ({ ...p, currentPatternId: pat.id }), false);
                        setActiveView('pattern');
                      }}
                      className="flex-1 min-w-0 text-left flex items-center gap-1.5"
                    >
                      <span
                        className="w-2 h-3.5 rounded-xs shrink-0"
                        style={{ backgroundColor: col }}
                      />
                      <span className="text-xs font-medium truncate">{pat.name}</span>
                    </button>
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setRenamingPatId(pat.id);
                          setPatNameDraft(pat.name);
                        }}
                        title={`Rename ${pat.name}`}
                        aria-label={`Rename ${pat.name}`}
                        className="h-6 w-6 rounded flex items-center justify-center text-[#9AA1B2]/60 lg:opacity-0 lg:group-hover:opacity-100 hover:text-[#F2B33D] transition-opacity"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                      {project.patterns.length > 1 ? (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            deletePattern(pat.id);
                          }}
                          title={`Delete ${pat.name}`}
                          aria-label={`Delete ${pat.name}`}
                          className="h-6 w-6 rounded flex items-center justify-center text-[#9AA1B2]/60 lg:opacity-0 lg:group-hover:opacity-100 hover:text-[#E5484D] transition-opacity"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      ) : (
                        <Music2 className="w-3 h-3 opacity-50 mx-1 shrink-0" />
                      )}
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>

        <div className="space-y-1.5">
          <div className="px-1 text-[10px] font-medium text-[#9AA1B2]">Automation Clips</div>
          <button
            onClick={() => addAutomationClip(6, 'Keys')}
            className="w-full px-2.5 py-2 lg:py-1.5 rounded bg-[#181B22] hover:bg-[#222632] border border-[#2E3342] text-xs text-[#E8EAF0] flex items-center gap-1.5"
          >
            <Plus className="w-3 h-3 text-[#5B8CFF]" />
            <span>Keys Vol Automation</span>
          </button>
          <button
            onClick={() => addAutomationClip(0, 'Master')}
            className="w-full px-2.5 py-2 lg:py-1.5 rounded bg-[#181B22] hover:bg-[#222632] border border-[#2E3342] text-xs text-[#E8EAF0] flex items-center gap-1.5"
          >
            <Plus className="w-3 h-3 text-[#F2B33D]" />
            <span>Master Fade Automation</span>
          </button>
        </div>

        {project.samples.length > 0 && (
          <div className="space-y-1">
            <div className="px-1 text-[10px] font-medium text-[#9AA1B2]">
              Audio Clips (Tap to Place)
            </div>
            {project.samples.map((s) => (
              <button
                key={s.id}
                onClick={() => {
                  handleDropSoundOnPlaylist({
                    kind: 'sample',
                    name: s.name,
                    color: 3,
                    sampleId: s.id,
                    instrument: {
                      type: 'sampler',
                      sampleId: s.id,
                      rootPitch: 60,
                      tune: 0,
                      decay: 1,
                    },
                  });
                  setPickerOpenMobile(false);
                }}
                className="w-full px-2.5 py-2 lg:py-1.5 rounded bg-[#181B22] hover:bg-[#222632] border border-[#262A36] text-left text-xs text-[#3DD6C6] flex items-center justify-between gap-1.5"
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <AudioWaveform className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{s.name}</span>
                </span>
                <span className="font-mono text-[10px] text-[#9AA1B2] shrink-0">
                  {s.durationSec.toFixed(1)}s
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="flex h-full bg-[#0F1115] overflow-hidden relative">
      {/* Desktop Docked Clip Picker (lg+) */}
      <div className="hidden lg:block w-52 border-r border-[#2E3342] shrink-0 h-full overflow-hidden">
        {pickerContent}
      </div>

      {/* Mobile / Tablet Slide-Over Clip Picker Drawer (< lg) */}
      {pickerOpenMobile && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-[1px] lg:hidden flex"
          onClick={() => setPickerOpenMobile(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-[270px] max-w-[82vw] h-full border-r border-[#2E3342] shadow-2xl"
          >
            {pickerContent}
          </div>
        </div>
      )}

      {/* Right Multi-Track Timeline */}
      <div
        className="flex-1 flex flex-col min-w-0 overflow-hidden relative"
        onDragEnter={(e) => {
          if (!isExternalFileDrag(e.dataTransfer)) return;
          e.preventDefault();
          externalDragCounterRef.current += 1;
          setExternalDragOver(true);
        }}
        onDragOver={(e) => {
          if (!isExternalFileDrag(e.dataTransfer)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }}
        onDragLeave={(e) => {
          if (!isExternalFileDrag(e.dataTransfer)) return;
          e.preventDefault();
          externalDragCounterRef.current = Math.max(0, externalDragCounterRef.current - 1);
          if (externalDragCounterRef.current === 0) setExternalDragOver(false);
        }}
        onDrop={(e) => {
          if (!isExternalFileDrag(e.dataTransfer)) return;
          e.preventDefault();
          externalDragCounterRef.current = 0;
          setExternalDragOver(false);
          void extractDroppedAudioItems(e.dataTransfer).then((items) => {
            if (items.length > 0) {
              void dropExternalFilesOnPlaylist(items);
            }
          });
        }}
      >
        {/* External OS File / Sound Pack Drop Banner */}
        {externalDragOver && (
          <div className="pointer-events-none absolute inset-x-3 top-12 z-40 px-4 py-2.5 rounded-lg bg-[#14171D]/95 border-2 border-dashed border-[#F2B33D] flex items-center justify-center gap-2.5 shadow-2xl">
            <FolderPlus className="w-5 h-5 text-[#F2B33D] shrink-0" />
            <span className="text-xs font-semibold text-[#E8EAF0]">
              Drop audio files or Sound Pack folders onto any Playlist track lane
            </span>
          </div>
        )}

        {/* Scrollable Playlist Toolbar (Zero Overlap!) */}
        <div className="h-11 md:h-10 px-2 md:px-3 bg-[#181B22] border-b border-[#2E3342] flex items-center justify-between gap-2 overflow-x-auto no-scrollbar shrink-0">
          <div className="flex items-center gap-1.5 md:gap-2 shrink-0">
            <button
              onClick={() => setPickerOpenMobile(true)}
              className="lg:hidden h-8 px-2.5 rounded bg-[#222632] border border-[#F2B33D]/50 text-xs font-medium text-[#F2B33D] flex items-center gap-1.5 whitespace-nowrap shrink-0 max-w-[128px]"
            >
              <Layers className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{activePickerPattern?.name ?? 'Clips'}</span>
            </button>

            {/* Tool Switcher */}
            <div className="flex items-center bg-[#0F1115] border border-[#2E3342] rounded p-0.5 shrink-0">
              {(
                [
                  { id: 'draw', icon: Pencil, title: 'Draw / Move Clips' },
                  { id: 'slice', icon: Scissors, title: 'Slice Clip' },
                  { id: 'mute', icon: VolumeX, title: 'Mute Clip' },
                  { id: 'delete', icon: Trash2, title: 'Delete Clip (or Right-Click)' },
                ] as const
              ).map((t) => {
                const Icon = t.icon;
                return (
                  <button
                    key={t.id}
                    onClick={() => setTool(t.id)}
                    title={t.title}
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

            {/* Snap Grid */}
            <select
              value={snapTicks}
              aria-label="Playlist Snap Grid"
              onChange={(e) => setSnapTicks(Number(e.target.value))}
              className="h-8 md:h-7 px-1.5 bg-[#0F1115] border border-[#2E3342] rounded font-mono text-xs text-[#E8EAF0] shrink-0"
            >
              <option value={TICKS_PER_BAR}>Bar</option>
              <option value={TICKS_PER_BEAT * 2}>1/2</option>
              <option value={TICKS_PER_BEAT}>1/4</option>
              <option value={TICKS_PER_BEAT / 4}>1/16</option>
            </select>

            <button
              onClick={toggleLoopRegion}
              className={`h-8 md:h-7 px-2.5 rounded border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                project.song.loopStart >= 0
                  ? 'bg-[#F2B33D]/20 border-[#F2B33D] text-[#F2B33D]'
                  : 'bg-[#14171D] border-[#2E3342] text-[#9AA1B2] hover:text-[#E8EAF0]'
              }`}
            >
              <Repeat className="w-3.5 h-3.5" />
              <span>Loop</span>
            </button>

            {/* Ableton-style Duplicate Clip (Ctrl+D) */}
            {selectedClip && (
              <button
                onClick={() => {
                  const nextId = duplicatePlaylistClip(selectedClip.id);
                  if (nextId !== null) setSelectedClipId(nextId);
                }}
                title="Duplicate selected clip right after it (Ctrl+D)"
                className="h-8 md:h-7 px-2.5 rounded bg-[#14171D] hover:bg-[#222632] border border-[#2E3342] text-xs text-[#E8EAF0] flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Copy className="w-3.5 h-3.5 text-[#F2B33D]" />
                <span>Dup</span>
              </button>
            )}

            {selectedClip && selectedClip.type === 'pattern' && (
              <button
                onClick={() => {
                  commitProject((p) => makeClipUnique(p, selectedClip.id));
                  showToast('Made pattern clip unique');
                }}
                className="h-8 md:h-7 px-2.5 rounded bg-[#14171D] hover:bg-[#222632] border border-[#2E3342] text-xs text-[#E8EAF0] flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <CopyPlus className="w-3.5 h-3.5 text-[#3DD6C6]" />
                <span>Unique</span>
              </button>
            )}

            {selectedClip && selectedClip.type === 'audio' && (
              <div className="flex items-center gap-2 bg-[#14171D] border border-[#2E3342] rounded px-2 py-1 min-h-8 shrink-0">
                <span className="text-[10px] font-mono text-[#9AA1B2] uppercase">Mix</span>
                <select
                  aria-label="Selected audio clip mixer insert"
                  value={selectedClip.mixerTrack === undefined ? 'track' : String(selectedClip.mixerTrack)}
                  onChange={(e) => {
                    const val = e.target.value;
                    setAudioClipMixerTrack(
                      selectedClip.id,
                      val === 'track' ? undefined : Number(val)
                    );
                  }}
                  className="bg-transparent text-xs font-mono font-semibold text-[#F2B33D] focus:outline-none max-w-[136px]"
                >
                  <option value="track" className="bg-[#181B22] text-[#E8EAF0]">
                    Track ({formatMixerInsertShort(
                      project.song.tracks.find((t) => t.id === selectedClip.trackId)?.mixerTrack ?? 0
                    )})
                  </option>
                  {Array.from({ length: MIXER_INSERTS + 1 }, (_, idx) => (
                    <option key={idx} value={String(idx)} className="bg-[#181B22] text-[#E8EAF0]">
                      {getMixerTrackLabel(idx)}
                    </option>
                  ))}
                </select>
                <label className="flex items-center gap-1 text-[10px] text-[#9AA1B2]">
                  <span>Fade in</span>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.01}
                    aria-label="Audio clip fade in seconds"
                    value={selectedClip.fadeInSec ?? 0}
                    onChange={(e) => {
                      const value = Number(e.target.value);
                      updateClips((list) => list.map((c) =>
                        c.id === selectedClip.id && c.type === 'audio' ? { ...c, fadeInSec: value } : c
                      ), false);
                    }}
                    className="w-14 jb-slider"
                  />
                  <span className="w-7 text-right font-mono text-[#E8EAF0]">
                    {(selectedClip.fadeInSec ?? 0).toFixed(1)}s
                  </span>
                </label>
                <label className="flex items-center gap-1 text-[10px] text-[#9AA1B2]">
                  <span>Fade out</span>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.01}
                    aria-label="Audio clip fade out seconds"
                    value={selectedClip.fadeOutSec ?? 0}
                    onChange={(e) => {
                      const value = Number(e.target.value);
                      updateClips((list) => list.map((c) =>
                        c.id === selectedClip.id && c.type === 'audio' ? { ...c, fadeOutSec: value } : c
                      ), false);
                    }}
                    className="w-14 jb-slider"
                  />
                  <span className="w-7 text-right font-mono text-[#E8EAF0]">
                    {(selectedClip.fadeOutSec ?? 0).toFixed(1)}s
                  </span>
                </label>
              </div>
            )}
          </div>

          {/* Right Zoom Controls: Track Height (S/M/L) + Deep Horizontal Zoom (28–480 px/bar) */}
          <div className="flex items-center gap-1.5 text-xs text-[#9AA1B2] shrink-0">
            <div
              className="flex items-center bg-[#0F1115] border border-[#2E3342] rounded p-0.5 shrink-0"
              title="Track row height"
            >
              {(['S', 'M', 'L'] as TrackHeightPreset[]).map((sz) => (
                <button
                  key={sz}
                  onClick={() => setTrackSize(sz)}
                  className={`h-6 w-6 rounded-xs font-mono text-[10px] font-bold transition-colors ${
                    trackSize === sz
                      ? 'bg-[#222632] text-[#F2B33D]'
                      : 'text-[#9AA1B2] hover:text-[#E8EAF0]'
                  }`}
                >
                  {sz}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 bg-[#0F1115] border border-[#2E3342] rounded px-1 py-0.5 shrink-0">
              <button
                onClick={() => stepZoom(-1)}
                title="Zoom Out (Ctrl+Scroll)"
                aria-label="Zoom out timeline"
                className="h-6 w-6 rounded-xs flex items-center justify-center text-[#9AA1B2] hover:text-[#E8EAF0] hover:bg-[#222632]"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <input
                type="range"
                min={MIN_PX_PER_BAR}
                max={MAX_PX_PER_BAR}
                value={pxPerBar}
                aria-label="Horizontal Timeline Zoom"
                onChange={(e) => setPxPerBar(Number(e.target.value))}
                className="w-16 md:w-24 jb-slider"
              />
              <button
                onClick={() => stepZoom(1)}
                title="Zoom In (Ctrl+Scroll)"
                aria-label="Zoom in timeline"
                className="h-6 w-6 rounded-xs flex items-center justify-center text-[#9AA1B2] hover:text-[#E8EAF0] hover:bg-[#222632]"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={handleFitZoom}
                title="Fit entire song in view"
                className="h-6 px-1.5 rounded-xs flex items-center gap-1 font-mono text-[10px] text-[#9AA1B2] hover:text-[#F2B33D] hover:bg-[#222632] whitespace-nowrap"
              >
                <Maximize2 className="w-3 h-3" />
                <span className="hidden sm:inline">Fit</span>
              </button>
            </div>
          </div>
        </div>

        {/* Scrollable Tracks Grid */}
        <div ref={timelineScrollRef} className="flex-1 overflow-auto relative">
          <div className="min-w-full w-max relative">
            {/* Bar Ruler */}
            <div className="sticky top-0 z-30 h-7 bg-[#14171D] border-b border-[#2E3342] flex">
              <div className="sticky left-0 z-40 w-[132px] md:w-[188px] shrink-0 bg-[#14171D] border-r border-[#2E3342] px-2 flex items-center justify-between gap-1 text-[10px] font-mono text-[#9AA1B2]">
                <span>TRACKS ({project.song.tracks.length})</span>
                <button
                  onClick={() => addPlaylistTrack()}
                  title="Add new Playlist track"
                  aria-label="Add Playlist Track"
                  className="h-5 px-1.5 rounded bg-[#222632] hover:bg-[#F2B33D] text-[#F2B33D] hover:text-[#1A1400] flex items-center gap-0.5 text-[10px] font-sans font-semibold transition-colors"
                >
                  <Plus className="w-3 h-3" />
                  <span className="hidden md:inline">Track</span>
                </button>
              </div>
              <div
                onClick={handleRulerClick}
                style={{ width: timelineWidth }}
                className="relative cursor-pointer select-none overflow-hidden shrink-0"
                title="Click ruler to seek song playhead (supports mid-clip audio seek)"
              >
                {project.song.loopStart >= 0 && project.song.loopEnd > project.song.loopStart && (
                  <div
                    style={{
                      left: project.song.loopStart * pxPerTick,
                      width: (project.song.loopEnd - project.song.loopStart) * pxPerTick,
                    }}
                    className="absolute top-0 bottom-0 bg-[#F2B33D]/20 border-x border-[#F2B33D]"
                  />
                )}
                {Array.from({ length: totalBars }).map((_, bar) => (
                  <div
                    key={bar}
                    style={{ left: bar * pxPerBar, width: pxPerBar }}
                    className="absolute top-0 bottom-0 border-l border-[#353B4C] pl-1.5 flex items-center text-[10px] font-mono tabular-nums text-[#9AA1B2]"
                  >
                    <span>{bar + 1}</span>
                    {pxPerBar >= 160 && (
                      <>
                        <span
                          style={{ left: '25%' }}
                          className="absolute bottom-0.5 text-[8px] text-[#9AA1B2]/50"
                        >
                          .2
                        </span>
                        <span
                          style={{ left: '50%' }}
                          className="absolute bottom-0.5 text-[8px] text-[#9AA1B2]/50"
                        >
                          .3
                        </span>
                        <span
                          style={{ left: '75%' }}
                          className="absolute bottom-0.5 text-[8px] text-[#9AA1B2]/50"
                        >
                          .4
                        </span>
                      </>
                    )}
                  </div>
                ))}
                {playMode === 'SONG' && (
                  <div
                    className="absolute top-0 bottom-0 w-0.5 bg-[#F2B33D]"
                    style={{ left: playheadTick * pxPerTick }}
                  />
                )}
              </div>
            </div>

            {/* Track Rows */}
            {project.song.tracks.map((track) => {
              const trackClips = project.song.clips.filter((c) => c.trackId === track.id);
              const isDropTarget = dragOverTrackId === track.id;
              const isSelectedTrack = selectedPlaylistTrackId === track.id;
              const isReorderTarget = dragReorderTargetId === track.id;
              const isEditingThisTrack = editingTrackId === track.id;

              return (
                <div
                  key={track.id}
                  style={{ height: rowH }}
                  className="flex border-b border-[#222632]"
                >
                  {/* Sticky Track Header (132px mobile, 188px desktop — select, reorder, inline rename, M/S, ⋮ menu) */}
                  <div
                    draggable={!isEditingThisTrack}
                    onDragStart={(e) => {
                      e.dataTransfer.setData('application/x-jeangbeat-track', String(track.id));
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragOver={(e) => {
                      if (e.dataTransfer.types.includes('application/x-jeangbeat-track')) {
                        e.preventDefault();
                        setDragReorderTargetId(track.id);
                      }
                    }}
                    onDragLeave={() => {
                      if (dragReorderTargetId === track.id) setDragReorderTargetId(null);
                    }}
                    onDrop={(e) => {
                      if (!e.dataTransfer.types.includes('application/x-jeangbeat-track')) return;
                      e.preventDefault();
                      setDragReorderTargetId(null);
                      const fromId = Number(e.dataTransfer.getData('application/x-jeangbeat-track'));
                      if (Number.isFinite(fromId) && fromId !== track.id) {
                        reorderPlaylistTrack(fromId, track.id);
                      }
                    }}
                    onClick={() => setSelectedPlaylistTrackId(track.id)}
                    className={`sticky left-0 z-20 w-[132px] md:w-[188px] shrink-0 border-r border-[#2E3342] px-1.5 md:px-2 flex items-center justify-between gap-1 cursor-pointer transition-colors shadow-[4px_0_12px_rgba(0,0,0,0.3)] md:shadow-none ${
                      isReorderTarget
                        ? 'bg-[#2A2314] border-t-2 border-t-[#F2B33D]'
                        : isSelectedTrack
                          ? 'bg-[#1D222E] ring-1 ring-inset ring-[#F2B33D]/45'
                          : 'bg-[#161922] hover:bg-[#1A1E28]'
                    }`}
                  >
                    <div className="flex items-center gap-1 min-w-0 flex-1">
                      <GripVertical className="hidden md:block w-3 h-3 text-[#9AA1B2]/40 hover:text-[#9AA1B2] shrink-0 cursor-grab" />
                      <span
                        className="w-1.5 h-6 rounded-xs shrink-0"
                        style={{ backgroundColor: channelColor(track.color) }}
                      />
                      {isEditingThisTrack ? (
                        <input
                          type="text"
                          autoFocus
                          value={trackNameDraft}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setTrackNameDraft(e.target.value)}
                          onBlur={() => commitInlineTrackRename(track.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commitInlineTrackRename(track.id);
                            } else if (e.key === 'Escape') {
                              setEditingTrackId(null);
                            }
                          }}
                          className="w-full min-w-0 h-6 px-1 bg-[#0F1115] border border-[#F2B33D] rounded text-[11px] text-[#E8EAF0] focus:outline-none"
                        />
                      ) : (
                        <span
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            setEditingTrackId(track.id);
                            setTrackNameDraft(track.name);
                          }}
                          title="Double-click to rename · Drag grip to reorder"
                          className="text-[11px] md:text-xs font-medium text-[#E8EAF0] truncate"
                        >
                          {track.name}
                        </span>
                      )}
                      {typeof track.mixerTrack === 'number' && track.mixerTrack > 0 && !isEditingThisTrack && (
                        <span
                          title={`Default Audio Route: ${getMixerTrackLabel(track.mixerTrack)}`}
                          className="hidden sm:inline-flex px-1 py-0.5 rounded-xs bg-[#0F1115] border border-[#2E3342] font-mono text-[9px] text-[#F2B33D] shrink-0"
                        >
                          {formatMixerInsertShort(track.mixerTrack)}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          commitProject((p) => ({
                            ...p,
                            song: {
                              ...p.song,
                              tracks: p.song.tracks.map((tr) =>
                                tr.id === track.id ? { ...tr, muted: !tr.muted } : tr
                              ),
                            },
                          }));
                        }}
                        title="Mute track"
                        className={`w-6 h-7 md:w-5 md:h-5 rounded-xs text-[10px] font-mono font-bold ${
                          track.muted
                            ? 'bg-[#262A36] text-[#9AA1B2]/50'
                            : 'bg-[#4CD964]/20 text-[#4CD964]'
                        }`}
                      >
                        M
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          commitProject((p) => ({
                            ...p,
                            song: {
                              ...p.song,
                              tracks: p.song.tracks.map((tr) =>
                                tr.id === track.id ? { ...tr, solo: !tr.solo } : tr
                              ),
                            },
                          }));
                        }}
                        title="Solo track"
                        className={`hidden md:flex items-center justify-center w-5 h-5 rounded-xs text-[10px] font-mono font-bold ${
                          track.solo
                            ? 'bg-[#F2B33D] text-[#1A1400]'
                            : 'bg-[#1D212C] text-[#9AA1B2]'
                        }`}
                      >
                        S
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedPlaylistTrackId(track.id);
                          setOpenTrackMenuId(track.id);
                        }}
                        title="Track options (Rename, Move, Color, Delete)"
                        aria-label={`Track options for ${track.name}`}
                        className="w-6 h-7 md:w-5 md:h-6 rounded flex items-center justify-center text-[#9AA1B2] hover:text-[#E8EAF0] hover:bg-[#222632] shrink-0"
                      >
                        <MoreVertical className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Timeline Lane */}
                  <div
                    onPointerDown={(e) => handleTrackLanePointerDown(e, track.id)}
                    onClick={(e) => handleTrackLaneClick(e, track.id)}
                    onContextMenu={(e) => e.preventDefault()}
                    onDragOver={(e) => {
                      if (isPlaylistClipDrag(e.dataTransfer)) {
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'copy';
                        setDragOverTrackId(track.id);
                      }
                    }}
                    onDragLeave={() => {
                      if (dragOverTrackId === track.id) setDragOverTrackId(null);
                    }}
                    onDrop={(e) => handleLaneDrop(e, track.id)}
                    style={{ width: timelineWidth }}
                    className={`relative shrink-0 transition-colors ${
                      isDropTarget
                        ? 'bg-[#F2B33D]/14 ring-1 ring-inset ring-[#F2B33D]/60'
                        : isSelectedTrack
                          ? 'bg-[#12151C]'
                          : 'bg-[#0F1115]'
                    }`}
                  >
                    {/* Dynamic Bar & Zoom-Adaptive Sub-Beat Grid */}
                    {Array.from({ length: totalBars }).map((_, bar) => (
                      <div
                        key={bar}
                        style={{ left: bar * pxPerBar, width: pxPerBar }}
                        className={`absolute top-0 bottom-0 border-l border-[#262A36] pointer-events-none ${
                          bar % 4 === 0 ? 'border-l-[#353B4C]' : ''
                        }`}
                      >
                        {pxPerBar >= 150 && (
                          <>
                            <div
                              style={{ left: '25%' }}
                              className="absolute top-0 bottom-0 border-l border-[#1E222D]"
                            />
                            <div
                              style={{ left: '50%' }}
                              className="absolute top-0 bottom-0 border-l border-[#242936]"
                            />
                            <div
                              style={{ left: '75%' }}
                              className="absolute top-0 bottom-0 border-l border-[#1E222D]"
                            />
                          </>
                        )}
                        {pxPerBar >= 300 &&
                          Array.from({ length: 16 }).map((_, step) =>
                            step % 4 === 0 ? null : (
                              <div
                                key={step}
                                style={{ left: `${(step / 16) * 100}%` }}
                                className="absolute top-0 bottom-0 border-l border-[#181B24]"
                              />
                            )
                          )}
                      </div>
                    ))}

                    {trackClips.map((clip) => {
                      const left = clip.startTick * pxPerTick;
                      const width = Math.max(18, clip.lengthTicks * pxPerTick);
                      const isSel = clip.id === selectedClipId;

                      const pat =
                        clip.type === 'pattern'
                          ? project.patterns.find((p) => p.id === clip.patternId)
                          : null;
                      const sample =
                        clip.type === 'audio'
                          ? project.samples.find((s) => s.id === clip.sampleId)
                          : null;

                      const colorHex =
                        clip.type === 'pattern'
                          ? channelColor(pat?.color ?? 0)
                          : channelColor(clip.color);

                      const title =
                        clip.type === 'pattern'
                          ? pat?.name ?? 'Pattern'
                          : clip.name;

                      return (
                        <div
                          key={clip.id}
                          onPointerDown={(e) => handleClipPointerDown(e, clip, 'move')}
                          onPointerMove={handleClipPointerMove}
                          onPointerUp={handleClipPointerUp}
                          onDoubleClick={() => {
                            if (clip.type === 'pattern' && pat) {
                              commitProject((p) => ({ ...p, currentPatternId: pat.id }), false);
                              setActiveView('pattern');
                            }
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            updateClips((list) => list.filter((c) => c.id !== clip.id));
                          }}
                          style={{
                            left,
                            width,
                            height: rowH - 6,
                            top: 3,
                            borderColor: isSel ? '#FFFFFF' : `${colorHex}AA`,
                          }}
                          className={`absolute rounded-sm border overflow-hidden select-none cursor-grab active:cursor-grabbing flex flex-col touch-none ${
                            clip.muted ? 'opacity-40' : 'opacity-100'
                          }`}
                        >
                          <div
                            style={{ backgroundColor: colorHex }}
                            className="h-4 px-1.5 flex items-center justify-between gap-1 text-[10px] font-semibold text-[#14110A] shrink-0"
                          >
                            <span className="truncate flex items-center gap-1">
                              {clip.type === 'automation' && <Sliders className="w-2.5 h-2.5" />}
                              {title}
                            </span>
                            <span className="flex items-center gap-1 shrink-0 font-mono text-[9px]">
                              {clip.type === 'audio' && (() => {
                                const resolvedIns = resolveAudioClipMixerTrack(project, clip);
                                return resolvedIns > 0 ? (
                                  <span className="px-1 rounded-xs bg-black/25 text-[#14110A] font-bold">
                                    {formatMixerInsertShort(resolvedIns)}
                                  </span>
                                ) : null;
                              })()}
                              {clip.muted && <span>MUTE</span>}
                            </span>
                          </div>

                          <div
                            style={{ backgroundColor: `${colorHex}22` }}
                            className="flex-1 relative overflow-hidden"
                          >
                            {clip.type === 'pattern' && pat && (
                              <div className="absolute inset-0">
                                {(() => {
                                  const patLen = patternLengthTicks(pat);
                                  const repeats = Math.ceil(clip.lengthTicks / patLen);
                                  const allNotes = Object.values(pat.notes).flat();
                                  return Array.from({ length: repeats }).map((_, rIdx) => (
                                    <React.Fragment key={rIdx}>
                                      {allNotes.map((n) => {
                                        const absStart = rIdx * patLen + n.startTick;
                                        if (absStart >= clip.lengthTicks) return null;
                                        const xPct = (absStart / clip.lengthTicks) * 100;
                                        const wPct = Math.max(
                                          1.2,
                                          (n.durationTicks / clip.lengthTicks) * 100
                                        );
                                        const yPct = Math.max(
                                          8,
                                          Math.min(84, 88 - ((n.pitch - 28) / 52) * 80)
                                        );
                                        return (
                                          <div
                                            key={`${rIdx}-${n.id}`}
                                            style={{
                                              left: `${xPct}%`,
                                              width: `${wPct}%`,
                                              top: `${yPct}%`,
                                              backgroundColor: colorHex,
                                            }}
                                            className="absolute h-[2px] rounded-xs opacity-90"
                                          />
                                        );
                                      })}
                                    </React.Fragment>
                                  ));
                                })()}
                              </div>
                            )}

                            {clip.type === 'audio' && sample && (
                              <div className="absolute inset-0 flex items-center gap-[1px] px-1">
                                {sliceAudioPeaksForClip(
                                  sample.peaks,
                                  clip,
                                  project.tempo,
                                  sample.durationSec
                                ).map((pk, idx) => (
                                  <div
                                    key={idx}
                                    style={{
                                      height: `${Math.max(12, pk * 90)}%`,
                                      backgroundColor: colorHex,
                                    }}
                                    className="flex-1 opacity-80"
                                  />
                                ))}
                              </div>
                            )}

                            {clip.type === 'automation' && (
                              <svg
                                viewBox="0 0 100 100"
                                preserveAspectRatio="none"
                                className="w-full h-full overflow-visible"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const rect = e.currentTarget.getBoundingClientRect();
                                  const tick = Math.round(
                                    ((e.clientX - rect.left) / rect.width) * clip.lengthTicks
                                  );
                                  const val = Math.max(
                                    0,
                                    Math.min(1, 1 - (e.clientY - rect.top) / rect.height)
                                  );
                                  updateAutomationPoints(clip.id, [...clip.points, { tick, value: val }]);
                                }}
                              >
                                <polyline
                                  fill="none"
                                  stroke={colorHex}
                                  strokeWidth="2.5"
                                  vectorEffect="non-scaling-stroke"
                                  points={clip.points
                                    .map(
                                      (pt) =>
                                        `${(pt.tick / Math.max(1, clip.lengthTicks)) * 100},${
                                          (1 - pt.value) * 100
                                        }`
                                    )
                                    .join(' ')}
                                />
                                {clip.points.map((pt, idx) => (
                                  <circle
                                    key={idx}
                                    cx={(pt.tick / Math.max(1, clip.lengthTicks)) * 100}
                                    cy={(1 - pt.value) * 100}
                                    r="4"
                                    fill="#FFFFFF"
                                    stroke={colorHex}
                                    strokeWidth="1.5"
                                    vectorEffect="non-scaling-stroke"
                                    className="cursor-ns-resize"
                                    onPointerDown={(e) => {
                                      e.stopPropagation();
                                      const svgRect = (
                                        e.currentTarget.ownerSVGElement as SVGSVGElement
                                      ).getBoundingClientRect();
                                      const onMove = (ev: PointerEvent) => {
                                        const nextTick = Math.max(
                                          0,
                                          Math.min(
                                            clip.lengthTicks,
                                            Math.round(
                                              ((ev.clientX - svgRect.left) / svgRect.width) *
                                                clip.lengthTicks
                                            )
                                          )
                                        );
                                        const nextVal = Math.max(
                                          0,
                                          Math.min(1, 1 - (ev.clientY - svgRect.top) / svgRect.height)
                                        );
                                        const copy = clip.points.map((p, i) =>
                                          i === idx ? { tick: nextTick, value: nextVal } : p
                                        );
                                        updateAutomationPoints(clip.id, copy);
                                      };
                                      const onUp = () => {
                                        window.removeEventListener('pointermove', onMove);
                                        window.removeEventListener('pointerup', onUp);
                                      };
                                      window.addEventListener('pointermove', onMove);
                                      window.addEventListener('pointerup', onUp);
                                    }}
                                  />
                                ))}
                              </svg>
                            )}
                          </div>

                          <div
                            onPointerDown={(e) => handleClipPointerDown(e, clip, 'resize')}
                            className="absolute right-0 top-0 bottom-0 w-4 md:w-2.5 cursor-ew-resize hover:bg-white/30"
                          />
                        </div>
                      );
                    })}

                    {(isPlaying || playheadTick > 0) && playMode === 'SONG' && (
                      <div
                        className={`absolute top-0 bottom-0 w-0.5 pointer-events-none z-20 ${
                          isPlaying ? 'bg-white' : 'bg-[#F2B33D]/80'
                        }`}
                        style={{ left: playheadTick * pxPerTick }}
                      />
                    )}
                  </div>
                </div>
              );
            })}

            {/* Add Playlist Track Footer Row */}
            <div className="flex h-10 border-b border-[#222632]/70">
              <div className="sticky left-0 z-20 w-[132px] md:w-[188px] shrink-0 bg-[#14171D] border-r border-[#2E3342] px-2 flex items-center">
                <button
                  onClick={() => addPlaylistTrack()}
                  className="w-full h-7 rounded bg-[#181B22] hover:bg-[#222632] border border-dashed border-[#2E3342] hover:border-[#F2B33D]/60 text-[11px] font-medium text-[#9AA1B2] hover:text-[#F2B33D] flex items-center justify-center gap-1 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Track</span>
                </button>
              </div>
              <div
                style={{ width: timelineWidth }}
                className="shrink-0 bg-[#0D0F13] flex items-center px-3 text-[11px] text-[#9AA1B2]/50 select-none"
              >
                Tip: Drag sounds, Sound Pack folders, or OS audio files onto any track lane · Ctrl+Scroll to zoom · Ctrl+D to duplicate clip
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Playlist Track Options Sheet (Rename, Mixer Route, Color, Move Up/Down, Solo, Delete) */}
      {activeMenuTrack && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setOpenTrackMenuId(null)}
        >
          <div
            ref={trackModalRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="playlist-track-options-title"
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-xs bg-[#181B22] border-t sm:border border-[#2E3342] rounded-t-2xl sm:rounded-xl shadow-2xl overflow-hidden pb-safe focus:outline-none"
          >
            <div className="px-4 py-3 bg-[#14171D] border-b border-[#2E3342] flex items-center justify-between">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="w-2.5 h-5 rounded-xs shrink-0"
                  style={{ backgroundColor: channelColor(activeMenuTrack.color) }}
                />
                <h2
                  id="playlist-track-options-title"
                  className="text-xs font-semibold text-[#E8EAF0] truncate"
                >
                  Track Options
                </h2>
              </div>
              <button
                onClick={() => setOpenTrackMenuId(null)}
                aria-label="Close Track Options"
                className="w-7 h-7 rounded flex items-center justify-center text-[#9AA1B2] hover:text-[#E8EAF0] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F2B33D]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3.5 space-y-3">
              {/* Inline Track Name */}
              <div className="space-y-1">
                <label htmlFor="playlist-track-name-input" className="text-[11px] text-[#9AA1B2]">
                  Track Name
                </label>
                <input
                  id="playlist-track-name-input"
                  type="text"
                  value={activeMenuTrack.name}
                  onChange={(e) => renamePlaylistTrack(activeMenuTrack.id, e.target.value)}
                  className="w-full h-9 px-2.5 bg-[#0F1115] border border-[#2E3342] focus:border-[#F2B33D] rounded text-xs font-medium text-[#E8EAF0] focus:outline-none"
                />
              </div>

              {/* Default Audio Mixer Insert Route */}
              <div className="space-y-1">
                <label htmlFor="playlist-track-mixer-select" className="text-[11px] text-[#9AA1B2]">
                  Default Audio Mixer Insert
                </label>
                <select
                  id="playlist-track-mixer-select"
                  value={activeMenuTrack.mixerTrack ?? 0}
                  onChange={(e) =>
                    setPlaylistTrackMixerTrack(activeMenuTrack.id, Number(e.target.value))
                  }
                  className="w-full h-9 px-2.5 bg-[#0F1115] border border-[#2E3342] focus:border-[#F2B33D] rounded font-mono text-xs font-semibold text-[#F2B33D] focus:outline-none"
                >
                  {Array.from({ length: MIXER_INSERTS + 1 }, (_, idx) => (
                    <option key={idx} value={idx}>
                      {getMixerTrackLabel(idx)}
                    </option>
                  ))}
                </select>
                <p className="text-[10px] text-[#9AA1B2]">
                  Audio clips on this track route here unless overridden per clip.
                </p>
              </div>

              {/* Color Swatches */}
              <div className="space-y-1">
                <span className="text-[11px] text-[#9AA1B2]">Track Color</span>
                <div className="flex items-center justify-between gap-1.5">
                  {JB_COLORS.channels.map((cHex, cIdx) => (
                    <button
                      key={cHex}
                      onClick={() => recolorPlaylistTrack(activeMenuTrack.id, cIdx)}
                      aria-label={`Track color ${cIdx + 1}`}
                      className={`h-6 flex-1 rounded-xs transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white ${
                        activeMenuTrack.color === cIdx ? 'ring-2 ring-white scale-105' : 'opacity-80'
                      }`}
                      style={{ backgroundColor: cHex }}
                    />
                  ))}
                </div>
              </div>

              {/* Solo / Mute Row */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() =>
                    commitProject((p) => ({
                      ...p,
                      song: {
                        ...p.song,
                        tracks: p.song.tracks.map((tr) =>
                          tr.id === activeMenuTrack.id ? { ...tr, muted: !tr.muted } : tr
                        ),
                      },
                    }))
                  }
                  className={`h-9 rounded text-xs font-medium border ${
                    activeMenuTrack.muted
                      ? 'bg-[#262A36] border-[#2E3342] text-[#9AA1B2]'
                      : 'bg-[#4CD964]/15 border-[#4CD964]/40 text-[#4CD964]'
                  }`}
                >
                  {activeMenuTrack.muted ? 'Muted' : 'Active'}
                </button>
                <button
                  onClick={() =>
                    commitProject((p) => ({
                      ...p,
                      song: {
                        ...p.song,
                        tracks: p.song.tracks.map((tr) =>
                          tr.id === activeMenuTrack.id ? { ...tr, solo: !tr.solo } : tr
                        ),
                      },
                    }))
                  }
                  className={`h-9 rounded text-xs font-medium border ${
                    activeMenuTrack.solo
                      ? 'bg-[#F2B33D] border-[#F2B33D] text-[#1A1400] font-semibold'
                      : 'bg-[#14171D] border-[#2E3342] text-[#E8EAF0]'
                  }`}
                >
                  Solo
                </button>
              </div>

              {/* Move Up / Move Down */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => movePlaylistTrack(activeMenuTrack.id, -1)}
                  className="h-9 rounded bg-[#14171D] hover:bg-[#222632] border border-[#2E3342] text-xs text-[#E8EAF0] flex items-center justify-center gap-1.5"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                  <span>Move Up</span>
                </button>
                <button
                  onClick={() => movePlaylistTrack(activeMenuTrack.id, 1)}
                  className="h-9 rounded bg-[#14171D] hover:bg-[#222632] border border-[#2E3342] text-xs text-[#E8EAF0] flex items-center justify-center gap-1.5"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                  <span>Move Down</span>
                </button>
              </div>

              {/* Delete Track */}
              <button
                onClick={() => {
                  const hadMultiple = project.song.tracks.length > 1;
                  deletePlaylistTrack(activeMenuTrack.id);
                  if (hadMultiple) setOpenTrackMenuId(null);
                }}
                disabled={project.song.tracks.length <= 1}
                className="w-full h-9 rounded bg-[#2A1417] hover:bg-[#3A191D] disabled:opacity-40 text-xs font-medium text-[#E5484D] flex items-center justify-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete Track</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
