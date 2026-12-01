import React, { useEffect, useRef, useState } from 'react';
import {
  Play,
  Pause,
  Square,
  Circle,
  Undo2,
  Redo2,
  FolderOpen,
  Download,
  Upload,
  Plus,
  Layers,
  Grid,
  Sliders,
  Music2,
  LayoutList,
  PanelLeft,
  ChevronDown,
  FileAudio,
  Split,
  Sparkles,
  Volume2,
  MoreHorizontal,
  X,
  Trash2,
  Pencil,
  Check,
  HelpCircle,
} from 'lucide-react';
import {
  MAX_TEMPO,
  MIN_TEMPO,
  StudioView,
  TICKS_PER_STEP,
  clampTempo,
  formatTempo,
  formatTickPosition,
} from '../model/types';
import { StudioStore } from '../store/useStudioStore';
import { getActivePattern, splitPatternByChannel } from '../model/operations';
import { useMidiInput } from '../hooks/useMidiInput';
import { StereoMeter } from './ui/Meter';

interface TransportBarProps {
  store: StudioStore;
}

const VIEW_TABS: { id: StudioView; label: string; shortLabel: string; icon: React.FC<{ className?: string }> }[] = [
  { id: 'pattern', label: 'Pattern', shortLabel: 'Pat', icon: Layers },
  { id: 'pianoroll', label: 'Piano Roll', shortLabel: 'Piano', icon: Music2 },
  { id: 'playlist', label: 'Playlist', shortLabel: 'Song', icon: LayoutList },
  { id: 'mixer', label: 'Mixer', shortLabel: 'Mix', icon: Sliders },
];

export const TransportBar: React.FC<TransportBarProps> = ({ store }) => {
  const {
    project,
    commitProject,
    activeView,
    setActiveView,
    isPlaying,
    isRecording,
    countInBeat,
    playMode,
    setPlayMode,
    metronome,
    setMetronome,
    metronomeVolume,
    setMetronomeVolume,
    playheadTick,
    togglePlay,
    stopPlayback,
    toggleRecord,
    undo,
    redo,
    canUndo,
    canRedo,
    browserOpen,
    setBrowserOpen,
    performPadsOpen,
    setPerformPadsOpen,
    setExportModalOpen,
    quickStartOpen,
    setQuickStartOpen,
    selectedChannelId,
    loadPreset,
    exportJbeatFile,
    importJbeatFile,
    deletePattern,
    renamePattern,
    showToast,
  } = store;

  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const [patternMenuOpen, setPatternMenuOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [tempoPopoverOpen, setTempoPopoverOpen] = useState(false);
  const [tempoDraft, setTempoDraft] = useState(() => formatTempo(project.tempo));
  const [isEditingTempo, setIsEditingTempo] = useState(false);
  const [popoverTempoDraft, setPopoverTempoDraft] = useState(() => formatTempo(project.tempo));
  const [isEditingPopoverTempo, setIsEditingPopoverTempo] = useState(false);
  const [renamingPatId, setRenamingPatId] = useState<number | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const selectedMidiChannel = project.channels.find((channel) => channel.id === selectedChannelId);
  const { state: midiState, connect: connectMidi, disconnect: disconnectMidi } =
    useMidiInput(selectedMidiChannel);
  const masterLimiterEnabled = Boolean(
    project.mixer.tracks
      .find((track) => track.index === 0)
      ?.effects.some((effect) => effect.type === 'LIMITER' && effect.enabled)
  );
  const midiStatusLabel =
    midiState.status === 'requesting'
      ? 'Requesting access…'
      : midiState.status === 'connected'
        ? `Connected · ${midiState.inputNames.join(', ')}`
        : midiState.status === 'no-inputs'
          ? 'Access granted · no MIDI input detected'
          : midiState.status === 'unsupported'
            ? 'Web MIDI unavailable in this browser/WebView'
            : midiState.status === 'denied'
              ? 'MIDI permission denied'
              : midiState.status === 'error'
                ? 'Could not access MIDI input'
                : 'Disconnected';
  const midiToggleDisabled =
    midiState.status === 'unsupported' || midiState.status === 'requesting';
  const toggleMidiConnection = () => {
    if (midiState.status === 'connected' || midiState.status === 'no-inputs') {
      disconnectMidi();
    } else {
      void connectMidi();
    }
  };

  const jbeatInputRef = useRef<HTMLInputElement | null>(null);
  const bpmDragRef = useRef<{ startY: number; startBpm: number; moved: boolean } | null>(null);
  const tapTimesRef = useRef<number[]>([]);
  const headerRef = useRef<HTMLElement | null>(null);

  // Sync BPM display drafts from project.tempo when not actively typing
  useEffect(() => {
    if (!isEditingTempo) {
      setTempoDraft(formatTempo(project.tempo));
    }
    if (!isEditingPopoverTempo) {
      setPopoverTempoDraft(formatTempo(project.tempo));
    }
  }, [isEditingPopoverTempo, isEditingTempo, project.tempo]);

  // Close popovers on outside click or Escape
  useEffect(() => {
    const onDocDown = (e: PointerEvent) => {
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) {
        setFileMenuOpen(false);
        setPatternMenuOpen(false);
        setTempoPopoverOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFileMenuOpen(false);
        setPatternMenuOpen(false);
        setTempoPopoverOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDocDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onDocDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const activePattern = getActivePattern(project);

  const applyTempo = (bpm: number) => {
    const safe = clampTempo(bpm);
    commitProject((p) => ({ ...p, tempo: safe }), false);
    setTempoDraft(formatTempo(safe));
    setPopoverTempoDraft(formatTempo(safe));
  };

  const commitTempoDraft = (raw: string) => {
    const cleaned = raw.replace(',', '.').trim();
    const parsed = Number(cleaned);
    if (cleaned.length > 0 && Number.isFinite(parsed) && parsed > 0) {
      applyTempo(parsed);
    } else {
      const fallback = formatTempo(project.tempo);
      setTempoDraft(fallback);
      setPopoverTempoDraft(fallback);
    }
  };

  const handleBpmBadgePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    bpmDragRef.current = { startY: e.clientY, startBpm: project.tempo, moved: false };
  };

  const handleBpmBadgePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!bpmDragRef.current) return;
    const dy = bpmDragRef.current.startY - e.clientY;
    if (Math.abs(dy) >= 4) {
      bpmDragRef.current.moved = true;
    }
    if (!bpmDragRef.current.moved) return;
    const next = clampTempo(Math.round(bpmDragRef.current.startBpm + dy * 0.5));
    if (next !== project.tempo) {
      applyTempo(next);
    }
  };

  const handleBpmBadgePointerUp = () => {
    const wasDrag = bpmDragRef.current?.moved ?? false;
    bpmDragRef.current = null;
    if (!wasDrag) {
      setTempoPopoverOpen((o) => !o);
      setFileMenuOpen(false);
      setPatternMenuOpen(false);
    }
  };

  const handleTapTempo = () => {
    const now = performance.now();
    const prev = tapTimesRef.current;
    if (prev.length > 0 && now - prev[prev.length - 1] > 2000) {
      tapTimesRef.current = [now];
      return;
    }
    const nextTaps = [...prev, now].slice(-5);
    tapTimesRef.current = nextTaps;
    if (nextTaps.length >= 2) {
      let totalInterval = 0;
      for (let i = 1; i < nextTaps.length; i++) {
        totalInterval += nextTaps[i] - nextTaps[i - 1];
      }
      const avgMs = totalInterval / (nextTaps.length - 1);
      const bpm = clampTempo(Math.round(60000 / Math.max(60, avgMs)));
      applyTempo(bpm);
    }
  };

  const createNewPattern = () => {
    commitProject((prev) => {
      const id = prev.nextId;
      const num = prev.patterns.length + 1;
      return {
        ...prev,
        nextId: prev.nextId + 1,
        currentPatternId: id,
        patterns: [
          ...prev.patterns,
          {
            id,
            name: `Pattern ${num}`,
            color: (num - 1) % 8,
            lengthSteps: 16,
            stepTicks: TICKS_PER_STEP,
            notes: {},
          },
        ],
      };
    });
    setPlayMode('PAT');
    setPatternMenuOpen(false);
    showToast('Created new pattern (PAT mode)');
  };

  const cloneCurrentPattern = () => {
    if (!activePattern) return;
    commitProject((prev) => {
      const id = prev.nextId;
      const clonedNotes = JSON.parse(JSON.stringify(activePattern.notes));
      return {
        ...prev,
        nextId: prev.nextId + 1,
        currentPatternId: id,
        patterns: [
          ...prev.patterns,
          {
            ...activePattern,
            id,
            name: `${activePattern.name} (Copy)`,
            notes: clonedNotes,
          },
        ],
      };
    });
    setPlayMode('PAT');
    setPatternMenuOpen(false);
    showToast('Cloned pattern (PAT mode)');
  };

  const handleSplitPattern = () => {
    if (!activePattern) return;
    commitProject((prev) => splitPatternByChannel(prev, activePattern.id));
    setPatternMenuOpen(false);
    showToast('Split pattern by channel');
  };

  const startRenamePattern = (patId: number, currentName: string) => {
    setRenamingPatId(patId);
    setRenameDraft(currentName);
  };

  const commitRenamePattern = (patId: number) => {
    if (renameDraft.trim()) {
      renamePattern(patId, renameDraft.trim());
    }
    setRenamingPatId(null);
  };

  return (
    <>
      <header
        ref={headerRef}
        className="grid grid-cols-[minmax(0,1fr)_auto] grid-rows-2 items-center bg-[#14171D] border-b border-[#2E3342] px-2 pb-1 gap-x-1.5 gap-y-1 md:h-12 md:grid-rows-1 md:flex md:justify-between md:gap-2.5 md:px-3 md:pt-0 md:pb-0 shrink-0 z-40"
      >
        {/* Left Zone: Browser Drawer Toggle + Brand (sm+) + Desktop 4-View Tabs (md+) */}
        <div className="col-start-1 row-start-1 flex items-center gap-1.5 md:gap-2.5 min-w-0 shrink-0">
          <button
            onClick={() => setBrowserOpen(!browserOpen)}
            title="Toggle Sound Browser"
            aria-label="Toggle Sound Browser"
            className={`h-9 w-9 md:h-8 md:w-8 rounded-md flex items-center justify-center border transition-colors shrink-0 ${
              browserOpen
                ? 'bg-[#222632] border-[#F2B33D]/60 text-[#F2B33D]'
                : 'bg-[#181B22] border-[#2E3342] text-[#9AA1B2] hover:text-[#E8EAF0]'
            }`}
          >
            <PanelLeft className="w-4 h-4" />
          </button>

          <span
            className="hidden sm:inline md:hidden lg:inline font-semibold text-[15px] tracking-tight text-[#E8EAF0] whitespace-nowrap shrink-0"
            style={{ fontFamily: 'Outfit, sans-serif' }}
          >
            Jeang<span className="text-[#F2B33D]">-Beat</span>
          </span>

          {/* Desktop / Tablet 4-View Switcher (Mobile uses Bottom Tab Bar) */}
          <nav className="hidden md:flex items-center gap-0.5 bg-[#0F1115] p-0.5 rounded-md border border-[#2E3342] shrink-0">
            {VIEW_TABS.map((tab) => {
              const Icon = tab.icon;
              const active = activeView === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveView(tab.id)}
                  className={`h-7 px-2 2xl:px-2.5 rounded text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-[#F2B33D] text-[#1A1400] font-semibold'
                      : 'text-[#9AA1B2] hover:text-[#E8EAF0] hover:bg-[#1D212C]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden xl:inline">{tab.label}</span>
                  <span className="xl:hidden">{tab.shortLabel}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Center Zone: Core FL Transport (always visible, zero overlap at 360px+) */}
        <div className="col-span-2 row-start-2 flex items-center gap-1 md:gap-2 min-w-0 w-full justify-between md:col-span-1 md:row-start-auto md:w-auto md:flex-1 md:justify-center shrink-0">
          {/* PAT / SONG Mode Switch */}
          <div className="flex flex-row md:flex-col bg-[#0F1115] border border-[#2E3342] rounded p-0.5 shrink-0">
            <button
              onClick={() => setPlayMode('PAT')}
              className={`h-7 min-w-8 px-2 md:h-auto md:min-w-0 md:px-1.5 md:py-[3px] text-[9px] font-mono font-bold leading-none rounded-xs transition-colors whitespace-nowrap ${
                playMode === 'PAT'
                  ? 'bg-[#F2B33D] text-[#1A1400]'
                  : 'text-[#9AA1B2] hover:text-[#E8EAF0]'
              }`}
              title="Pattern mode"
            >
              PAT
            </button>
            <button
              onClick={() => setPlayMode('SONG')}
              className={`h-7 min-w-8 px-2 md:h-auto md:min-w-0 md:px-1.5 md:py-[3px] text-[9px] font-mono font-bold leading-none rounded-xs transition-colors whitespace-nowrap ${
                playMode === 'SONG'
                  ? 'bg-[#3DD6C6] text-[#081A18]'
                  : 'text-[#9AA1B2] hover:text-[#E8EAF0]'
              }`}
              title="Song mode"
            >
              SONG
            </button>
          </div>

          {/* Play / Pause / Stop / Record */}
          <div className="flex items-center gap-0.5 bg-[#181B22] border border-[#2E3342] rounded-md p-0.5 shrink-0">
            <button
              onClick={togglePlay}
              title={
                isPlaying
                  ? 'Pause at current position (Space)'
                  : playheadTick > 0
                    ? `Resume from ${formatTickPosition(playheadTick)} (Space)`
                    : 'Play (Space)'
              }
              aria-label={
                isPlaying
                  ? 'Pause playback'
                  : playheadTick > 0
                    ? 'Resume playback'
                    : 'Play'
              }
              aria-pressed={isPlaying}
              className={`h-8 w-9 md:h-7 md:w-8 rounded flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F2B33D] ${
                isPlaying
                  ? 'bg-[#4CD964] text-[#081A0C]'
                  : playheadTick > 0
                    ? 'bg-[#F2B33D]/20 text-[#F2B33D] ring-1 ring-inset ring-[#F2B33D]/60 hover:bg-[#F2B33D]/30'
                    : 'text-[#E8EAF0] hover:bg-[#222632]'
              }`}
            >
              {isPlaying ? (
                <Pause className="w-3.5 h-3.5 fill-current" />
              ) : (
                <Play className="w-3.5 h-3.5 fill-current" />
              )}
            </button>
            <button
              onClick={stopPlayback}
              title="Stop & Reset to Bar 1"
              aria-label="Stop and reset to start"
              className="h-8 w-8 md:h-7 md:w-7 rounded flex items-center justify-center text-[#9AA1B2] hover:text-[#E8EAF0] hover:bg-[#222632] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F2B33D]"
            >
              <Square className="w-3 h-3 fill-current" />
            </button>
            <button
              onClick={toggleRecord}
              title="Live Step Record (4-Beat Count-In when stopped)"
              aria-label="Record"
              className={`h-8 w-8 md:h-7 md:w-7 rounded flex items-center justify-center transition-colors ${
                countInBeat !== null
                  ? 'bg-[#F2B33D] text-[#1A1400] font-mono text-xs font-extrabold animate-pulse'
                  : isRecording
                    ? 'bg-[#E5484D] text-white'
                    : 'text-[#E5484D]/80 hover:bg-[#222632] hover:text-[#E5484D]'
              }`}
            >
              {countInBeat !== null ? countInBeat : <Circle className="w-3 h-3 fill-current" />}
            </button>
          </div>

          {/* Digital LCD Clock (lg+ inline; mobile/tablet inside Studio Sheet) */}
          <div
            className="hidden lg:flex h-8 px-2 bg-[#0A0C10] border border-[#2E3342] rounded-md items-center font-mono tabular-nums shrink-0"
            title="Bar : Beat : Step"
          >
            <span
              className={`text-xs font-semibold tracking-wider ${
                countInBeat !== null ? 'text-[#E5484D]' : 'text-[#F2B33D]'
              }`}
            >
              {countInBeat !== null ? `CNT ${countInBeat}/4` : formatTickPosition(playheadTick)}
            </span>
          </div>

          {/* Free-Type BPM LCD + Drag/Click Quick Tempo Editor Popover */}
          <div className="relative shrink-0">
            <div className="h-9 md:h-8 pl-1.5 pr-1 bg-[#0A0C10] border border-[#2E3342] focus-within:border-[#F2B33D] rounded-md flex items-center gap-0.5 shrink-0 transition-colors">
              <input
                type="text"
                inputMode="decimal"
                value={tempoDraft}
                onFocus={(e) => {
                  setIsEditingTempo(true);
                  e.currentTarget.select();
                }}
                onChange={(e) => setTempoDraft(e.target.value)}
                onBlur={() => {
                  setIsEditingTempo(false);
                  commitTempoDraft(tempoDraft);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitTempoDraft(tempoDraft);
                    e.currentTarget.blur();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setTempoDraft(formatTempo(project.tempo));
                    e.currentTarget.blur();
                  }
                }}
                aria-label="Tempo BPM"
                title="Type any custom BPM (10–999, decimals supported) and press Enter"
                className="w-11 bg-transparent text-right font-mono tabular-nums text-xs md:text-sm font-semibold text-[#E8EAF0] focus:outline-none"
              />
              <button
                type="button"
                onPointerDown={handleBpmBadgePointerDown}
                onPointerMove={handleBpmBadgePointerMove}
                onPointerUp={handleBpmBadgePointerUp}
                onPointerCancel={() => {
                  bpmDragRef.current = null;
                }}
                title="Click for Quick Tempo Editor · Drag vertically to nudge BPM"
                aria-label="Open Tempo Quick Editor"
                className={`h-7 md:h-6 px-1 rounded flex items-center gap-0.5 font-mono text-[9px] md:text-[10px] cursor-ns-resize touch-none transition-colors ${
                  tempoPopoverOpen
                    ? 'bg-[#F2B33D]/20 text-[#F2B33D]'
                    : 'text-[#9AA1B2] hover:text-[#E8EAF0] hover:bg-[#181B22]'
                }`}
              >
                <span>BPM</span>
                <ChevronDown className="w-2.5 h-2.5 shrink-0" />
              </button>
            </div>

            {tempoPopoverOpen && (
              <div className="absolute right-0 sm:left-1/2 sm:-translate-x-1/2 sm:right-auto mt-1.5 w-64 bg-[#181B22] border border-[#2E3342] rounded-lg shadow-2xl p-3 z-50 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#E8EAF0]">Tempo Editor</span>
                  <span className="font-mono text-[10px] text-[#9AA1B2] tabular-nums">
                    {MIN_TEMPO}–{MAX_TEMPO} BPM
                  </span>
                </div>

                {/* Direct Custom Numeric Input */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    commitTempoDraft(popoverTempoDraft);
                    setIsEditingPopoverTempo(false);
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    type="text"
                    inputMode="decimal"
                    value={popoverTempoDraft}
                    onFocus={(e) => {
                      setIsEditingPopoverTempo(true);
                      e.currentTarget.select();
                    }}
                    onChange={(e) => setPopoverTempoDraft(e.target.value)}
                    onBlur={() => {
                      setIsEditingPopoverTempo(false);
                      commitTempoDraft(popoverTempoDraft);
                    }}
                    placeholder="e.g. 92.5 or 140"
                    className="flex-1 h-9 px-2.5 bg-[#0F1115] border border-[#2E3342] focus:border-[#F2B33D] rounded font-mono tabular-nums text-sm font-semibold text-[#E8EAF0] focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="h-9 px-3 rounded bg-[#F2B33D] hover:bg-[#F5C05B] text-[#1A1400] text-xs font-semibold whitespace-nowrap shrink-0"
                  >
                    Set
                  </button>
                </form>

                {/* Fine Nudge & Half/Double Controls */}
                <div className="grid grid-cols-4 gap-1">
                  {[
                    { label: '-1', delta: -1 },
                    { label: '-0.5', delta: -0.5 },
                    { label: '+0.5', delta: 0.5 },
                    { label: '+1', delta: 1 },
                  ].map((step) => (
                    <button
                      key={step.label}
                      type="button"
                      onClick={() => applyTempo(project.tempo + step.delta)}
                      className="h-8 rounded bg-[#14171D] hover:bg-[#222632] border border-[#2E3342] font-mono text-xs text-[#E8EAF0]"
                    >
                      {step.label}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => applyTempo(project.tempo / 2)}
                    className="h-8 rounded bg-[#14171D] hover:bg-[#222632] border border-[#2E3342] font-mono text-xs text-[#3DD6C6]"
                  >
                    ½× Half
                  </button>
                  <button
                    type="button"
                    onClick={() => applyTempo(project.tempo * 2)}
                    className="h-8 rounded bg-[#14171D] hover:bg-[#222632] border border-[#2E3342] font-mono text-xs text-[#3DD6C6]"
                  >
                    2× Double
                  </button>
                </div>

                {/* Common Beatmaker BPM Presets */}
                <div className="grid grid-cols-4 gap-1">
                  {[85, 92, 108, 120, 140, 150, 160, 174].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => applyTempo(preset)}
                      className={`h-7 rounded border font-mono tabular-nums text-[11px] transition-colors ${
                        Math.abs(project.tempo - preset) < 0.01
                          ? 'bg-[#F2B33D]/20 border-[#F2B33D] text-[#F2B33D] font-bold'
                          : 'bg-[#0F1115] border-[#262A36] text-[#9AA1B2] hover:text-[#E8EAF0]'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={handleTapTempo}
                  className="w-full h-8 rounded bg-[#222632] hover:bg-[#2C3242] active:bg-[#F2B33D] active:text-[#1A1400] border border-[#2E3342] font-mono text-xs font-bold text-[#F2B33D] transition-colors"
                >
                  TAP TEMPO ({formatTempo(project.tempo)})
                </button>
              </div>
            )}
          </div>

          {/* Tap Tempo Button (xl+ inline; mobile/tablet inside Studio Sheet) */}
          <button
            onClick={handleTapTempo}
            title="Tap repeatedly to set BPM"
            className="hidden xl:flex h-8 px-2 rounded-md bg-[#181B22] hover:bg-[#222632] active:bg-[#F2B33D] active:text-[#1A1400] border border-[#2E3342] font-mono text-[11px] font-bold text-[#9AA1B2] hover:text-[#E8EAF0] items-center justify-center transition-colors shrink-0"
          >
            TAP
          </button>

          {/* Metronome (xl+ inline; inside mobile/tablet menu otherwise) */}
          <button
            onClick={() => setMetronome(!metronome)}
            title="Toggle Metro rimshot click with beat-one accent"
            className={`hidden xl:flex h-8 px-2 rounded-md border text-xs font-medium items-center gap-1 transition-colors whitespace-nowrap shrink-0 ${
              metronome
                ? 'bg-[#F2B33D]/20 border-[#F2B33D] text-[#F2B33D]'
                : 'bg-[#181B22] border-[#2E3342] text-[#9AA1B2] hover:text-[#E8EAF0]'
            }`}
          >
            <Volume2 className="w-3.5 h-3.5" />
            <span className="hidden 2xl:inline">Metro</span>
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={metronomeVolume}
            onChange={(e) => setMetronomeVolume(Number(e.target.value))}
            aria-label="Metro volume"
            title={`Metro volume ${Math.round(metronomeVolume * 100)}%`}
            className="hidden 2xl:block w-14 jb-slider"
          />

          {/* Pattern Picker Dropdown (lg+ inline; < lg inside Studio Sheet & Rack header) */}
          <div className="relative hidden lg:block shrink-0">
            <button
              onClick={() => {
                setPatternMenuOpen((o) => !o);
                setFileMenuOpen(false);
              }}
              className="h-8 px-2 bg-[#181B22] hover:bg-[#222632] border border-[#2E3342] rounded-md text-xs font-medium text-[#E8EAF0] flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <span className="text-[#9AA1B2] font-mono text-[10px]">PAT</span>
              <span className="max-w-[76px] 2xl:max-w-[104px] truncate">
                {activePattern?.name ?? 'Pattern 1'}
              </span>
              <ChevronDown className="w-3.5 h-3.5 text-[#9AA1B2] shrink-0" />
            </button>

            {patternMenuOpen && (
              <div className="absolute right-0 mt-1 w-64 bg-[#181B22] border border-[#2E3342] rounded-lg shadow-2xl py-1 z-50">
                <div className="px-2.5 py-1 text-[10px] font-medium text-[#9AA1B2] flex items-center justify-between">
                  <span>Select Pattern</span>
                  <span className="font-mono">{project.patterns.length}</span>
                </div>
                <div className="max-h-52 overflow-y-auto">
                  {project.patterns.map((pat) => {
                    const isCurrent = pat.id === project.currentPatternId;
                    const isRenaming = renamingPatId === pat.id;
                    return (
                      <div
                        key={pat.id}
                        className={`group px-2 py-1 flex items-center gap-1 hover:bg-[#222632] ${
                          isCurrent ? 'bg-[#222632]/70' : ''
                        }`}
                      >
                        {isRenaming ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              commitRenamePattern(pat.id);
                            }}
                            className="flex-1 flex items-center gap-1 min-w-0"
                          >
                            <input
                              type="text"
                              autoFocus
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onBlur={() => commitRenamePattern(pat.id)}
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
                              title="Save name"
                            >
                              <Check className="w-3 h-3" />
                            </button>
                          </form>
                        ) : (
                          <>
                            <button
                              onClick={() => {
                                commitProject((p) => ({ ...p, currentPatternId: pat.id }), false);
                                setPatternMenuOpen(false);
                              }}
                              className={`flex-1 min-w-0 py-0.5 px-1 text-left text-xs flex items-center justify-between gap-2 ${
                                isCurrent ? 'text-[#F2B33D] font-semibold' : 'text-[#E8EAF0]'
                              }`}
                            >
                              <span className="truncate">{pat.name}</span>
                              <span className="text-[10px] font-mono text-[#9AA1B2] shrink-0">
                                {pat.lengthSteps}st
                              </span>
                            </button>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                startRenamePattern(pat.id, pat.name);
                              }}
                              title={`Rename ${pat.name}`}
                              aria-label={`Rename ${pat.name}`}
                              className="h-6 w-6 rounded flex items-center justify-center text-[#9AA1B2]/60 opacity-0 group-hover:opacity-100 hover:text-[#F2B33D] hover:bg-[#14171D] shrink-0 transition-opacity"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                            {project.patterns.length > 1 && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  deletePattern(pat.id);
                                }}
                                title={`Delete ${pat.name}`}
                                aria-label={`Delete ${pat.name}`}
                                className="h-6 w-6 rounded flex items-center justify-center text-[#9AA1B2]/60 opacity-0 group-hover:opacity-100 hover:text-[#E5484D] hover:bg-[#2A1417] shrink-0 transition-opacity"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
                <div className="my-1 border-t border-[#2E3342]" />
                <button
                  onClick={createNewPattern}
                  className="w-full px-3 py-1.5 text-left text-xs text-[#E8EAF0] hover:bg-[#222632] flex items-center gap-2"
                >
                  <Plus className="w-3.5 h-3.5 text-[#F2B33D]" />
                  <span>New Pattern</span>
                </button>
                <button
                  onClick={cloneCurrentPattern}
                  className="w-full px-3 py-1.5 text-left text-xs text-[#E8EAF0] hover:bg-[#222632] flex items-center gap-2"
                >
                  <Layers className="w-3.5 h-3.5 text-[#3DD6C6]" />
                  <span>Clone Current Pattern</span>
                </button>
                <button
                  onClick={handleSplitPattern}
                  className="w-full px-3 py-1.5 text-left text-xs text-[#E8EAF0] hover:bg-[#222632] flex items-center gap-2"
                >
                  <Split className="w-3.5 h-3.5 text-[#5B8CFF]" />
                  <span>Split by Channel</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Right Zone: Desktop Controls (md+) + Mobile Studio Menu Trigger (< xl / < md) */}
        <div className="col-start-2 row-start-1 flex items-center justify-self-end gap-1.5 shrink-0">
          {/* Desktop Undo/Redo */}
          <div className="hidden xl:flex items-center gap-0.5 bg-[#181B22] border border-[#2E3342] rounded-md p-0.5">
            <button
              onClick={undo}
              disabled={!canUndo}
              title="Undo (Ctrl+Z)"
              className="h-7 w-7 rounded flex items-center justify-center text-[#9AA1B2] hover:text-[#E8EAF0] hover:bg-[#222632] disabled:opacity-30 transition-colors"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={redo}
              disabled={!canRedo}
              title="Redo (Ctrl+Shift+Z)"
              className="h-7 w-7 rounded flex items-center justify-center text-[#9AA1B2] hover:text-[#E8EAF0] hover:bg-[#222632] disabled:opacity-30 transition-colors"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Desktop Pads Toggle */}
          <button
            onClick={() => setPerformPadsOpen(!performPadsOpen)}
            title="Toggle Live Perform Pads"
            className={`hidden lg:flex h-8 px-2.5 rounded-md border text-xs font-medium items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
              performPadsOpen
                ? 'bg-[#F2B33D]/20 border-[#F2B33D] text-[#F2B33D]'
                : 'bg-[#181B22] border-[#2E3342] text-[#E8EAF0] hover:bg-[#222632]'
            }`}
          >
            <Grid className="w-3.5 h-3.5" />
            <span className="hidden xl:inline">Pads</span>
          </button>

          <div className="hidden 2xl:flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={toggleMidiConnection}
              disabled={midiToggleDisabled}
              aria-label={`MIDI input: ${midiStatusLabel}`}
              aria-pressed={midiState.status === 'connected'}
              title={midiStatusLabel}
              className={`h-8 px-2 rounded-md border text-[10px] font-semibold disabled:opacity-40 ${
                midiState.status === 'connected'
                  ? 'bg-[#3DD6C6]/15 border-[#3DD6C6]/60 text-[#3DD6C6]'
                  : 'bg-[#181B22] border-[#2E3342] text-[#9AA1B2] hover:text-[#E8EAF0]'
              }`}
            >
              MIDI
            </button>
            <div
              className="flex items-center gap-1.5 px-1.5 py-1 rounded bg-[#181B22] border border-[#2E3342]"
              title={`Master bus stereo level · limiter insert ${masterLimiterEnabled ? 'enabled' : 'disabled'}`}
            >
              <span className="text-[9px] font-semibold text-[#9AA1B2]">MST</span>
              <StereoMeter
                trackIndex={0}
                height={22}
                width={28}
                ariaLabel="Master bus stereo level meter"
              />
            </div>
          </div>

          {/* Desktop File Menu (lg+ inline; < lg inside Studio Sheet) */}
          <div className="relative hidden lg:block">
            <button
              onClick={() => {
                setFileMenuOpen((o) => !o);
                setPatternMenuOpen(false);
              }}
              className="h-8 px-2.5 bg-[#181B22] hover:bg-[#222632] border border-[#2E3342] rounded-md text-xs font-medium text-[#E8EAF0] flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <FolderOpen className="w-3.5 h-3.5 text-[#9AA1B2]" />
              <span className="hidden xl:inline">File</span>
            </button>

            {fileMenuOpen && (
              <div className="absolute right-0 mt-1 w-60 bg-[#181B22] border border-[#2E3342] rounded-lg shadow-2xl py-1.5 z-50">
                <div className="px-3 py-1">
                  <label className="block text-[10px] text-[#9AA1B2] mb-1">Project Name</label>
                  <input
                    type="text"
                    value={project.name}
                    onChange={(e) => commitProject((p) => ({ ...p, name: e.target.value }), false)}
                    className="w-full h-7 px-2 text-xs bg-[#0F1115] border border-[#2E3342] rounded text-[#E8EAF0] focus:outline-none focus:border-[#F2B33D]"
                  />
                </div>
                <div className="my-1.5 border-t border-[#2E3342]" />
                <div className="px-3 py-0.5 text-[10px] text-[#9AA1B2]">Starter Templates</div>
                <button
                  onClick={() => {
                    loadPreset('demo');
                    setFileMenuOpen(false);
                  }}
                  className="w-full px-3 py-1.5 text-left text-xs text-[#E8EAF0] hover:bg-[#222632] flex items-center gap-2"
                >
                  <Sparkles className="w-3.5 h-3.5 text-[#F2B33D]" />
                  <span>Phnom Penh Midnight (140)</span>
                </button>
                <button
                  onClick={() => {
                    loadPreset('khmer');
                    setFileMenuOpen(false);
                  }}
                  className="w-full px-3 py-1.5 text-left text-xs text-[#E8EAF0] hover:bg-[#222632] flex items-center gap-2"
                >
                  <Music2 className="w-3.5 h-3.5 text-[#FF8A3D]" />
                  <span>Angkor Pulse (108 Khmer)</span>
                </button>
                <button
                  onClick={() => {
                    loadPreset('empty');
                    setFileMenuOpen(false);
                  }}
                  className="w-full px-3 py-1.5 text-left text-xs text-[#E8EAF0] hover:bg-[#222632] flex items-center gap-2"
                >
                  <Plus className="w-3.5 h-3.5 text-[#9AA1B2]" />
                  <span>New Empty Project</span>
                </button>
                <div className="my-1.5 border-t border-[#2E3342]" />
                <button
                  onClick={() => {
                    void exportJbeatFile();
                    setFileMenuOpen(false);
                  }}
                  className="w-full px-3 py-1.5 text-left text-xs text-[#E8EAF0] hover:bg-[#222632] flex items-center gap-2"
                >
                  <Download className="w-3.5 h-3.5 text-[#3DD6C6]" />
                  <span>Save Project (.jbeat)</span>
                </button>
                <button
                  onClick={() => {
                    jbeatInputRef.current?.click();
                    setFileMenuOpen(false);
                  }}
                  className="w-full px-3 py-1.5 text-left text-xs text-[#E8EAF0] hover:bg-[#222632] flex items-center gap-2"
                >
                  <Upload className="w-3.5 h-3.5 text-[#5B8CFF]" />
                  <span>Open Project (.jbeat)</span>
                </button>
              </div>
            )}
          </div>

          {/* Desktop Export WAV CTA */}
          <button
            onClick={() => setExportModalOpen(true)}
            className="hidden md:flex h-8 px-2.5 bg-[#F2B33D] hover:bg-[#F5C05B] text-[#1A1400] font-semibold text-xs rounded-md items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            <FileAudio className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden 2xl:inline">Export WAV</span>
            <span className="2xl:hidden">WAV</span>
          </button>

          {/* Compact Quick-Start Help Toggle */}
          <button
            onClick={() => setQuickStartOpen(!quickStartOpen)}
            title="Toggle Quick-Start Guide"
            aria-label="Toggle Quick-Start Guide"
            aria-pressed={quickStartOpen}
            className={`hidden md:flex h-8 w-8 rounded-md border items-center justify-center transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F2B33D] ${
              quickStartOpen
                ? 'bg-[#F2B33D]/20 border-[#F2B33D] text-[#F2B33D]'
                : 'bg-[#181B22] border-[#2E3342] text-[#9AA1B2] hover:text-[#E8EAF0] hover:bg-[#222632]'
            }`}
          >
            <HelpCircle className="w-4 h-4" />
          </button>

          {/* Mobile, tablet, and compact desktop overflow menu (< 2xl) */}
          <button
            onClick={() => setMobileMenuOpen(true)}
            aria-label="Open Studio Menu"
            title="Studio Menu (Pattern, Pads, Metronome, File, Export)"
            className="relative 2xl:hidden h-9 w-9 md:h-8 md:w-8 rounded-md bg-[#181B22] hover:bg-[#222632] border border-[#2E3342] text-[#E8EAF0] flex items-center justify-center shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F2B33D]"
          >
            <MoreHorizontal className="w-4 h-4 text-[#F2B33D]" />
            {(metronome || performPadsOpen || midiState.status === 'connected') && (
              <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-[#3DD6C6]" />
            )}
          </button>
        </div>

        <input
          ref={jbeatInputRef}
          type="file"
          accept=".jbeat,.json,application/json,*/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void importJbeatFile(file);
            e.target.value = '';
          }}
        />
      </header>

      {/* Mobile / Tablet Studio Menu Slide-Over Sheet */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[2px] flex justify-end"
          onClick={() => setMobileMenuOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-[310px] max-w-[88vw] h-full bg-[#14171D] border-l border-[#2E3342] flex flex-col shadow-2xl overflow-hidden"
          >
            <div className="h-12 px-4 bg-[#181B22] border-b border-[#2E3342] flex items-center justify-between shrink-0">
              <span
                className="font-semibold text-sm text-[#E8EAF0]"
                style={{ fontFamily: 'Outfit, sans-serif' }}
              >
                Jeang<span className="text-[#F2B33D]">-Beat</span> Studio
              </span>
              <button
                onClick={() => setMobileMenuOpen(false)}
                className="h-9 w-9 rounded-md flex items-center justify-center text-[#9AA1B2] hover:text-[#E8EAF0] hover:bg-[#222632]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3.5 pb-safe space-y-4">
              {/* Live Song Position & Quick Tools */}
              <div className="p-3 rounded-lg bg-[#0F1115] border border-[#262A36] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-[#9AA1B2]">Position</span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono tabular-nums text-sm font-bold text-[#F2B33D]">
                      {countInBeat !== null
                        ? `CNT ${countInBeat}/4`
                        : formatTickPosition(playheadTick)}
                    </span>
                    <button
                      onClick={handleTapTempo}
                      className="h-7 px-2.5 rounded bg-[#181B22] active:bg-[#F2B33D] active:text-[#1A1400] border border-[#2E3342] font-mono text-[11px] font-bold text-[#F2B33D]"
                    >
                      TAP {formatTempo(project.tempo)}
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => setMetronome(!metronome)}
                    className={`h-10 rounded-md border text-xs font-medium flex items-center justify-center gap-1.5 ${
                      metronome
                        ? 'bg-[#F2B33D]/20 border-[#F2B33D] text-[#F2B33D]'
                        : 'bg-[#181B22] border-[#2E3342] text-[#E8EAF0]'
                    }`}
                  >
                    <Volume2 className="w-3.5 h-3.5" />
                    <span>Metro {metronome ? 'On' : 'Off'}</span>
                  </button>
                  <button
                    onClick={() => {
                      setPerformPadsOpen(!performPadsOpen);
                      setMobileMenuOpen(false);
                    }}
                    className={`h-10 rounded-md border text-xs font-medium flex items-center justify-center gap-1.5 ${
                      performPadsOpen
                        ? 'bg-[#F2B33D]/20 border-[#F2B33D] text-[#F2B33D]'
                        : 'bg-[#181B22] border-[#2E3342] text-[#E8EAF0]'
                    }`}
                  >
                    <Grid className="w-3.5 h-3.5" />
                    <span>Perform Pads</span>
                  </button>
                </div>
                <label className="flex items-center gap-3 rounded-md border border-[#2E3342] bg-[#181B22] px-3 py-2 text-xs text-[#9AA1B2]">
                  <Volume2 className="w-3.5 h-3.5 shrink-0" />
                  <span className="w-20 shrink-0">Metro volume</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={metronomeVolume}
                    onChange={(e) => setMetronomeVolume(Number(e.target.value))}
                    aria-label="Metro volume"
                    className="flex-1 jb-slider"
                  />
                  <span className="w-8 text-right font-mono tabular-nums text-[#E8EAF0]">
                    {Math.round(metronomeVolume * 100)}%
                  </span>
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={undo}
                    disabled={!canUndo}
                    className="h-9 rounded-md bg-[#181B22] border border-[#2E3342] text-xs text-[#E8EAF0] disabled:opacity-35 flex items-center justify-center gap-1.5"
                  >
                    <Undo2 className="w-3.5 h-3.5" />
                    <span>Undo</span>
                  </button>
                  <button
                    onClick={redo}
                    disabled={!canRedo}
                    className="h-9 rounded-md bg-[#181B22] border border-[#2E3342] text-xs text-[#E8EAF0] disabled:opacity-35 flex items-center justify-center gap-1.5"
                  >
                    <Redo2 className="w-3.5 h-3.5" />
                    <span>Redo</span>
                  </button>
                </div>
                <button
                  onClick={() => {
                    setQuickStartOpen(!quickStartOpen);
                    setMobileMenuOpen(false);
                  }}
                  className="w-full h-9 rounded-md bg-[#181B22] border border-[#2E3342] text-xs text-[#F2B33D] flex items-center justify-center gap-1.5"
                >
                  <HelpCircle className="w-3.5 h-3.5" />
                  <span>{quickStartOpen ? 'Hide Quick-Start Bar' : 'Show Quick-Start Guide'}</span>
                </button>
              </div>

              {/* Persistent MIDI input and Master bus status */}
              <section className="p-3 rounded-lg bg-[#0F1115] border border-[#262A36] space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="text-xs font-semibold text-[#E8EAF0]">MIDI Input</h3>
                    <p role="status" aria-live="polite" className="mt-1 text-[10px] leading-relaxed text-[#9AA1B2] break-words">
                      {midiStatusLabel}
                    </p>
                    {midiState.inputNames.length > 0 && (
                      <p className="mt-1 text-[10px] text-[#737B8D]">
                        Notes route to {selectedMidiChannel?.name ?? 'no selected channel'}.
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={toggleMidiConnection}
                    disabled={midiToggleDisabled}
                    aria-pressed={midiState.status === 'connected'}
                    className={`h-10 min-w-24 px-3 rounded-md border text-xs font-semibold disabled:opacity-40 shrink-0 ${
                      midiState.status === 'connected'
                        ? 'bg-[#3DD6C6]/15 border-[#3DD6C6]/60 text-[#3DD6C6]'
                        : 'bg-[#181B22] border-[#2E3342] text-[#E8EAF0]'
                    }`}
                  >
                    {midiState.status === 'requesting'
                      ? 'Requesting…'
                      : midiState.status === 'connected' || midiState.status === 'no-inputs'
                        ? 'Disconnect'
                        : 'Connect MIDI'}
                  </button>
                </div>
                <p className="text-[10px] leading-relaxed text-[#737B8D]">
                  Hold notes on synth and 808 channels; drum and sampler channels play one-shot hits.
                </p>
                <div className="flex items-center justify-between gap-2 border-t border-[#262A36] pt-2">
                  <div>
                    <div className="text-[11px] font-medium text-[#E8EAF0]">Master bus</div>
                    <div
                      className="text-[9px] text-[#9AA1B2]"
                      title="Existing Master LIMITER insert; compressor-style dynamics, not a guaranteed true-peak ceiling"
                    >
                      Limiter FX {masterLimiterEnabled ? 'on' : 'off'}
                    </div>
                  </div>
                  <StereoMeter
                    trackIndex={0}
                    height={30}
                    width={36}
                    ariaLabel="Master bus stereo level meter, post-fader"
                  />
                </div>
              </section>

              {/* Pattern Switcher */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#E8EAF0]">Patterns</span>
                  <button
                    onClick={createNewPattern}
                    className="text-xs font-medium text-[#F2B33D] flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    New
                  </button>
                </div>
                <div className="space-y-1 max-h-48 overflow-y-auto">
                  {project.patterns.map((pat) => {
                    const isCurrent = pat.id === project.currentPatternId;
                    const isRenaming = renamingPatId === pat.id;
                    return (
                      <div
                        key={pat.id}
                        className={`w-full h-9 px-2 rounded-md border flex items-center gap-1 ${
                          isCurrent
                            ? 'bg-[#222632] border-[#F2B33D]'
                            : 'bg-[#181B22] border-[#262A36]'
                        }`}
                      >
                        {isRenaming ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              commitRenamePattern(pat.id);
                            }}
                            className="flex-1 flex items-center gap-1 min-w-0"
                          >
                            <input
                              type="text"
                              autoFocus
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onBlur={() => commitRenamePattern(pat.id)}
                              className="flex-1 min-w-0 h-7 px-2 bg-[#0F1115] border border-[#F2B33D] rounded text-xs text-[#E8EAF0] focus:outline-none"
                            />
                            <button
                              type="submit"
                              onMouseDown={(e) => e.preventDefault()}
                              className="h-7 w-7 rounded bg-[#F2B33D] text-[#1A1400] flex items-center justify-center shrink-0"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                          </form>
                        ) : (
                          <>
                            <button
                              onClick={() => {
                                commitProject((p) => ({ ...p, currentPatternId: pat.id }), false);
                                setMobileMenuOpen(false);
                              }}
                              className={`flex-1 min-w-0 px-1 text-left text-xs flex items-center justify-between gap-1.5 ${
                                isCurrent ? 'text-[#F2B33D] font-semibold' : 'text-[#E8EAF0]'
                              }`}
                            >
                              <span className="truncate">{pat.name}</span>
                              <span className="font-mono text-[10px] text-[#9AA1B2] shrink-0">
                                {pat.lengthSteps}st
                              </span>
                            </button>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                startRenamePattern(pat.id, pat.name);
                              }}
                              aria-label={`Rename ${pat.name}`}
                              className="h-7 w-7 rounded flex items-center justify-center text-[#9AA1B2] hover:text-[#F2B33D] shrink-0"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            {project.patterns.length > 1 && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  deletePattern(pat.id);
                                }}
                                aria-label={`Delete ${pat.name}`}
                                className="h-7 w-7 rounded flex items-center justify-center text-[#9AA1B2] hover:text-[#E5484D] shrink-0"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => {
                      cloneCurrentPattern();
                      setMobileMenuOpen(false);
                    }}
                    className="h-9 rounded-md bg-[#181B22] border border-[#2E3342] text-xs text-[#E8EAF0] flex items-center justify-center gap-1.5"
                  >
                    <Layers className="w-3.5 h-3.5 text-[#3DD6C6]" />
                    <span>Clone</span>
                  </button>
                  <button
                    onClick={() => {
                      handleSplitPattern();
                      setMobileMenuOpen(false);
                    }}
                    className="h-9 rounded-md bg-[#181B22] border border-[#2E3342] text-xs text-[#E8EAF0] flex items-center justify-center gap-1.5"
                  >
                    <Split className="w-3.5 h-3.5 text-[#5B8CFF]" />
                    <span>Split Ch</span>
                  </button>
                </div>
              </div>

              {/* Project & Files */}
              <div className="space-y-2 pt-2 border-t border-[#2E3342]">
                <label className="block text-xs font-semibold text-[#E8EAF0]">
                  Project & Export
                </label>
                <input
                  type="text"
                  value={project.name}
                  onChange={(e) => commitProject((p) => ({ ...p, name: e.target.value }), false)}
                  className="w-full h-9 px-2.5 text-xs bg-[#0F1115] border border-[#2E3342] rounded-md text-[#E8EAF0] focus:outline-none focus:border-[#F2B33D]"
                />
                <button
                  onClick={() => {
                    setMobileMenuOpen(false);
                    setExportModalOpen(true);
                  }}
                  className="w-full h-10 rounded-md bg-[#F2B33D] text-[#1A1400] font-semibold text-xs flex items-center justify-center gap-2"
                >
                  <FileAudio className="w-4 h-4" />
                  <span>Export Studio WAV</span>
                </button>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => {
                      void exportJbeatFile();
                      setMobileMenuOpen(false);
                    }}
                    className="h-9 rounded-md bg-[#181B22] border border-[#2E3342] text-xs text-[#E8EAF0] flex items-center justify-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5 text-[#3DD6C6]" />
                    <span>Save .jbeat</span>
                  </button>
                  <button
                    onClick={() => {
                      jbeatInputRef.current?.click();
                      setMobileMenuOpen(false);
                    }}
                    className="h-9 rounded-md bg-[#181B22] border border-[#2E3342] text-xs text-[#E8EAF0] flex items-center justify-center gap-1.5"
                  >
                    <Upload className="w-3.5 h-3.5 text-[#5B8CFF]" />
                    <span>Open .jbeat</span>
                  </button>
                </div>

                <div className="pt-2 space-y-1.5">
                  <div className="text-[11px] text-[#9AA1B2]">Starter Templates</div>
                  <button
                    onClick={() => {
                      loadPreset('demo');
                      setMobileMenuOpen(false);
                    }}
                    className="w-full h-9 px-3 rounded-md bg-[#181B22] border border-[#262A36] text-left text-xs text-[#E8EAF0] flex items-center gap-2"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-[#F2B33D]" />
                    <span>Phnom Penh Midnight (140)</span>
                  </button>
                  <button
                    onClick={() => {
                      loadPreset('khmer');
                      setMobileMenuOpen(false);
                    }}
                    className="w-full h-9 px-3 rounded-md bg-[#181B22] border border-[#262A36] text-left text-xs text-[#E8EAF0] flex items-center gap-2"
                  >
                    <Music2 className="w-3.5 h-3.5 text-[#FF8A3D]" />
                    <span>Angkor Pulse (108 Khmer)</span>
                  </button>
                  <button
                    onClick={() => {
                      loadPreset('empty');
                      setMobileMenuOpen(false);
                    }}
                    className="w-full h-9 px-3 rounded-md bg-[#181B22] border border-[#262A36] text-left text-xs text-[#E8EAF0] flex items-center gap-2"
                  >
                    <Plus className="w-3.5 h-3.5 text-[#9AA1B2]" />
                    <span>New Empty Project</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
