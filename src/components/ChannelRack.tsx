import React, { useEffect, useRef, useState } from 'react';
import {
  Plus,
  MoreVertical,
  Sliders,
  BarChart3,
  Music2,
  Trash2,
  Copy,
  Eraser,
  ArrowUp,
  ArrowDown,
  CircleDot,
  LayoutGrid,
  X,
  Sparkles,
} from 'lucide-react';
import {
  Channel,
  JB_COLORS,
  channelColor,
  defaultInstrumentPitch,
  isMelodicInstrument,
  patternLengthTicks,
  SWING_PRESETS,
} from '../model/types';
import {
  addChannelToProject,
  fillChannelEveryNSteps,
  getActivePattern,
  humanizeChannelNotes,
  toggleChannelStep,
  updatePatternNotes,
} from '../model/operations';
import { BrowserDragPayload, StudioStore } from '../store/useStudioStore';
import { Knob } from './ui/Knob';
import { RingView } from './RingView';
import { audioEngine } from '../audio/audioEngine';

interface ChannelRackProps {
  store: StudioStore;
}

type GraphMode = 'velocity' | 'pan' | 'finePitch';

export const ChannelRack: React.FC<ChannelRackProps> = ({ store }) => {
  const {
    project,
    commitProject,
    selectedChannelId,
    setSelectedChannelId,
    setEditingChannelId,
    setActiveView,
    setSelectedMixerTrack,
    isPlaying,
    isRecording,
    playMode,
    playheadTick,
    handleDropSoundOnChannelRack,
    deleteChannel: removeChannelFromProject,
    showToast,
  } = store;

  const [subMode, setSubMode] = useState<'rack' | 'ring'>('rack');
  const [graphOpen, setGraphOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );
  const [graphMode, setGraphMode] = useState<GraphMode>('velocity');
  const [customSwingOpen, setCustomSwingOpen] = useState(false);
  const [openMenuChannelId, setOpenMenuChannelId] = useState<number | null>(null);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [dragOverChannelId, setDragOverChannelId] = useState<number | 'root' | null>(null);
  const [ledLevels, setLedLevels] = useState<Record<number, number>>({});

  const paintStateRef = useRef<{ channelId: number; turnOn: boolean } | null>(null);
  const rackScrollRef = useRef<HTMLDivElement | null>(null);
  const graphScrollRef = useRef<HTMLDivElement | null>(null);
  const syncingScrollRef = useRef<'rack' | 'graph' | null>(null);

  const pattern = getActivePattern(project);
  const totalPatternTicks = pattern ? patternLengthTicks(pattern) : 384;
  const activeStep =
    isPlaying && playMode === 'PAT' && pattern
      ? Math.floor((playheadTick % totalPatternTicks) / pattern.stepTicks)
      : -1;

  // Live hardware LED feedback loop
  useEffect(() => {
    if (!isPlaying) {
      setLedLevels({});
      return;
    }
    let raf = 0;
    const loop = () => {
      const next: Record<number, number> = {};
      for (const ch of project.channels) {
        const lvl = audioEngine.getChannelActivity(ch.id);
        if (lvl > 0.02) next[ch.id] = lvl;
      }
      setLedLevels(next);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying, project.channels]);

  useEffect(() => {
    const clearPaint = () => {
      paintStateRef.current = null;
    };
    window.addEventListener('pointerup', clearPaint);
    return () => window.removeEventListener('pointerup', clearPaint);
  }, []);

  if (!pattern) return null;

  const selectedChannel =
    project.channels.find((c) => c.id === selectedChannelId) ?? project.channels[0];

  const stepGridMinWidth = pattern.lengthSteps * 34;

  const syncScrollFromRack = () => {
    if (syncingScrollRef.current === 'graph') return;
    if (rackScrollRef.current && graphScrollRef.current) {
      syncingScrollRef.current = 'rack';
      graphScrollRef.current.scrollLeft = rackScrollRef.current.scrollLeft;
      requestAnimationFrame(() => {
        syncingScrollRef.current = null;
      });
    }
  };

  const syncScrollFromGraph = () => {
    if (syncingScrollRef.current === 'rack') return;
    if (rackScrollRef.current && graphScrollRef.current) {
      syncingScrollRef.current = 'graph';
      rackScrollRef.current.scrollLeft = graphScrollRef.current.scrollLeft;
      requestAnimationFrame(() => {
        syncingScrollRef.current = null;
      });
    }
  };

  const hasStepAt = (channelId: number, stepIdx: number) => {
    const targetTick = stepIdx * pattern.stepTicks;
    return (pattern.notes[channelId] ?? []).some(
      (n) => Math.abs(n.startTick - targetTick) < pattern.stepTicks / 2
    );
  };

  const getStepNote = (channelId: number, stepIdx: number) => {
    const targetTick = stepIdx * pattern.stepTicks;
    return (pattern.notes[channelId] ?? []).find(
      (n) => Math.abs(n.startTick - targetTick) < pattern.stepTicks / 2
    );
  };

  const setStepExplicit = (channelId: number, stepIdx: number, turnOn: boolean) => {
    const exists = hasStepAt(channelId, stepIdx);
    if (exists === turnOn) return;
    commitProject((p) => toggleChannelStep(p, channelId, stepIdx));
  };

  const updateChannel = (channelId: number, patch: Partial<Channel>, record = true) => {
    commitProject(
      (prev) => ({
        ...prev,
        channels: prev.channels.map((c) => (c.id === channelId ? { ...c, ...patch } : c)),
      }),
      record
    );
  };

  const moveChannel = (channelId: number, dir: -1 | 1) => {
    commitProject((prev) => {
      const idx = prev.channels.findIndex((c) => c.id === channelId);
      const target = idx + dir;
      if (idx < 0 || target < 0 || target >= prev.channels.length) return prev;
      const list = [...prev.channels];
      const [item] = list.splice(idx, 1);
      list.splice(target, 0, item);
      return { ...prev, channels: list };
    });
    setOpenMenuChannelId(null);
  };

  const deleteChannel = (channelId: number) => {
    removeChannelFromProject(channelId);
    setOpenMenuChannelId(null);
  };

  const cloneChannel = (ch: Channel) => {
    commitProject((prev) => {
      const { project: next, channel } = addChannelToProject(
        prev,
        `${ch.name} 2`,
        JSON.parse(JSON.stringify(ch.instrument)),
        ch.mixerTrack,
        ch.color
      );
      setSelectedChannelId(channel.id);
      return next;
    });
    setOpenMenuChannelId(null);
    showToast(`Cloned "${ch.name}"`);
  };

  const handleGraphBarEdit = (stepIdx: number, e: React.PointerEvent<HTMLDivElement>) => {
    if (!selectedChannel) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const norm = Math.max(0, Math.min(1, 1 - (e.clientY - rect.top) / rect.height));
    const targetTick = stepIdx * pattern.stepTicks;
    const existing = pattern.notes[selectedChannel.id] ?? [];
    const note = existing.find((n) => Math.abs(n.startTick - targetTick) < pattern.stepTicks / 2);
    if (!note) return;

    const updated = existing.map((n) => {
      if (n.id !== note.id) return n;
      if (graphMode === 'velocity') return { ...n, velocity: Math.max(12, Math.round(norm * 127)) };
      if (graphMode === 'pan') return { ...n, pan: Number((norm * 2 - 1).toFixed(2)) };
      return { ...n, finePitch: Math.round((norm * 2 - 1) * 100) };
    });
    commitProject((p) => updatePatternNotes(p, pattern.id, selectedChannel.id, updated), false);
  };

  const parseDropPayload = (e: React.DragEvent): BrowserDragPayload | null => {
    try {
      const raw = e.dataTransfer.getData('application/x-jeangbeat-sound');
      if (!raw) return null;
      return JSON.parse(raw) as BrowserDragPayload;
    } catch {
      return null;
    }
  };

  const addQuickInstrument = (kind: 'kick' | '808' | 'synth' | 'chhing' | 'skor') => {
    const specs: Record<typeof kind, { name: string; inst: Channel['instrument']; color: number }> = {
      kick: {
        name: 'New Kick',
        inst: { type: 'drum', sound: 'KICK', tune: 0, decay: 0.9, chokeGroup: 0 },
        color: 0,
      },
      '808': {
        name: '808 Sub',
        inst: { type: 'bass808', decay: 1.1, glide: 0.08, drive: 0.35, punch: 0.45, tune: 0 },
        color: 6,
      },
      synth: {
        name: 'Lead Synth',
        inst: {
          type: 'synth',
          waveform: 'SAW',
          cutoff: 0.55,
          resonance: 0.28,
          attack: 0.01,
          decay: 0.35,
          sustain: 0.55,
          release: 0.25,
          detune: 10,
          envAmount: 0.38,
        },
        color: 7,
      },
      chhing: {
        name: 'Chhing',
        inst: { type: 'drum', sound: 'CHHING', tune: 0, decay: 0.8, chokeGroup: 2 },
        color: 0,
      },
      skor: {
        name: 'Skor Drum',
        inst: { type: 'drum', sound: 'SKOR', tune: 0, decay: 0.9, chokeGroup: 0 },
        color: 2,
      },
    };
    const s = specs[kind];
    commitProject((prev) => {
      const { project: next, channel } = addChannelToProject(prev, s.name, s.inst, undefined, s.color);
      setSelectedChannelId(channel.id);
      return next;
    });
    setAddMenuOpen(false);
    showToast(`Added "${s.name}" channel`);
  };

  const activeMenuChannel =
    openMenuChannelId !== null
      ? project.channels.find((c) => c.id === openMenuChannelId) ?? null
      : null;

  const setVariationSlot = (slot: 'a' | 'b', patternId: number | null) => {
    commitProject((prev) => ({
      ...prev,
      variationPair: {
        a: prev.variationPair?.a ?? null,
        b: prev.variationPair?.b ?? null,
        [slot]: patternId,
      },
    }));
  };

  const activateVariation = (slot: 'a' | 'b') => {
    const patternId = project.variationPair?.[slot];
    if (typeof patternId === 'number' && project.patterns.some((p) => p.id === patternId)) {
      commitProject((prev) => ({ ...prev, currentPatternId: patternId }), false);
      return;
    }
    setVariationSlot(slot, pattern.id);
    showToast(`Assigned "${pattern.name}" to ${slot.toUpperCase()}`);
  };

  return (
    <div className="flex flex-col h-full bg-[#0F1115] overflow-hidden relative">
      {/* Pattern Workspace Sub-Toolbar (Horizontally Scrollable, Zero Overlap!) */}
      <div className="h-11 md:h-10 px-2 md:px-3 bg-[#181B22] border-b border-[#2E3342] flex items-center justify-between gap-2 overflow-x-auto no-scrollbar shrink-0">
        <div className="flex items-center gap-2 shrink-0">
          {/* Rack / Ring Mode Switch */}
          <div className="flex items-center bg-[#0F1115] border border-[#2E3342] rounded p-0.5 shrink-0">
            <button
              onClick={() => setSubMode('rack')}
              className={`h-7 md:h-6 px-2.5 rounded-sm text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                subMode === 'rack'
                  ? 'bg-[#222632] text-[#F2B33D] font-semibold'
                  : 'text-[#9AA1B2] hover:text-[#E8EAF0]'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5 shrink-0" />
              <span>Rack</span>
            </button>
            <button
              onClick={() => setSubMode('ring')}
              className={`h-7 md:h-6 px-2.5 rounded-sm text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                subMode === 'ring'
                  ? 'bg-[#222632] text-[#F2B33D] font-semibold'
                  : 'text-[#9AA1B2] hover:text-[#E8EAF0]'
              }`}
            >
              <CircleDot className="w-3.5 h-3.5 shrink-0" />
              <span>Ring</span>
            </button>
          </div>

          <div className="h-4 w-px bg-[#2E3342] shrink-0" />

          {/* Pattern Steps & Meter */}
          <select
            value={pattern.lengthSteps}
            aria-label="Pattern Length"
            onChange={(e) => {
              const steps = Number(e.target.value);
              commitProject((p) => ({
                ...p,
                patterns: p.patterns.map((pat) =>
                  pat.id === pattern.id ? { ...pat, lengthSteps: steps } : pat
                ),
              }));
            }}
            className="h-7 md:h-6 px-1.5 bg-[#0F1115] border border-[#2E3342] rounded font-mono text-xs text-[#E8EAF0] focus:outline-none focus:border-[#F2B33D] shrink-0"
          >
            <option value={16}>16 st</option>
            <option value={32}>32 st</option>
            <option value={48}>48 st</option>
            <option value={64}>64 st</option>
          </select>

          <select
            value={pattern.stepTicks}
            aria-label="Meter"
            onChange={(e) => {
              const st = Number(e.target.value);
              commitProject((p) => ({
                ...p,
                patterns: p.patterns.map((pat) =>
                  pat.id === pattern.id
                    ? { ...pat, stepTicks: st, lengthSteps: st === 32 ? 12 : 16 }
                    : pat
                ),
              }));
            }}
            className="h-7 md:h-6 px-1.5 bg-[#0F1115] border border-[#2E3342] rounded font-mono text-xs text-[#E8EAF0] focus:outline-none focus:border-[#F2B33D] shrink-0"
          >
            <option value={24}>4/4</option>
            <option value={32}>12/8</option>
          </select>

          {/* Swing Control */}
          <div className="flex items-center gap-1.5 text-xs shrink-0">
            <span className="text-[#9AA1B2] whitespace-nowrap">Swing</span>
            <div className="flex items-center gap-0.5">
              {SWING_PRESETS.map((value) => {
                const label = value === 0 ? 'Off' : String(Math.round(value * 100));
                return (
                <button
                  key={value}
                  type="button"
                  aria-label={`Set swing to ${value === 0 ? 'off' : `${label}%`}`}
                  aria-pressed={!customSwingOpen && Math.abs(project.swing - value) < 0.001}
                  onClick={() => {
                    setCustomSwingOpen(false);
                    commitProject((p) => ({ ...p, swing: value }), false);
                  }}
                  className={`h-6 px-1.5 rounded border text-[10px] font-mono ${
                    !customSwingOpen && Math.abs(project.swing - value) < 0.001
                      ? 'bg-[#F2B33D] border-[#F2B33D] text-[#1A1400] font-bold'
                      : 'bg-[#14171D] border-[#2E3342] text-[#9AA1B2] hover:text-[#E8EAF0]'
                  }`}
                >
                  {label}
                </button>
                );
              })}
              <button
                type="button"
                aria-pressed={customSwingOpen}
                onClick={() => {
                  setCustomSwingOpen(true);
                }}
                className={`h-6 px-1.5 rounded border text-[10px] font-medium ${
                  customSwingOpen
                    ? 'bg-[#222632] border-[#F2B33D] text-[#F2B33D]'
                    : 'bg-[#14171D] border-[#2E3342] text-[#9AA1B2] hover:text-[#E8EAF0]'
                }`}
              >
                Custom
              </button>
            </div>
            {customSwingOpen && (
              <input
                type="range"
                min={0}
                max={0.75}
                step={0.01}
                value={project.swing}
                onChange={(e) =>
                  commitProject((p) => ({ ...p, swing: Number(e.target.value) }), false)
                }
                aria-label="Custom project swing"
                className="w-14 md:w-20 jb-slider"
              />
            )}
            <span className="font-mono tabular-nums text-[10px] text-[#E8EAF0] w-7">
              {Math.round(project.swing * 100)}%
            </span>
          </div>

          <div className="flex items-center gap-1 border-l border-[#2E3342] pl-2 shrink-0" title="Assign patterns to A/B slots, then tap A or B to switch instantly">
            <span className="text-[10px] font-semibold text-[#9AA1B2]">A/B</span>
            {(['a', 'b'] as const).map((slot) => {
              const slotPatternId = project.variationPair?.[slot] ?? null;
              const slotActive = slotPatternId === pattern.id;
              return (
                <div key={slot} className="flex items-center gap-0.5">
                  <button
                    type="button"
                    aria-label={`Switch to pattern ${slot.toUpperCase()}`}
                    title={slotPatternId === null ? `Assign current pattern to ${slot.toUpperCase()}` : `Switch to ${slot.toUpperCase()}`}
                    onClick={() => activateVariation(slot)}
                    className={`h-7 w-7 rounded border text-[11px] font-bold ${
                      slotActive
                        ? 'bg-[#F2B33D] border-[#F2B33D] text-[#1A1400]'
                        : 'bg-[#14171D] border-[#2E3342] text-[#E8EAF0] hover:border-[#F2B33D]/60'
                    }`}
                  >
                    {slot.toUpperCase()}
                  </button>
                  <select
                    aria-label={`Assign pattern ${slot.toUpperCase()} slot`}
                    value={slotPatternId ?? ''}
                    onChange={(e) => setVariationSlot(slot, e.target.value ? Number(e.target.value) : null)}
                    className="h-7 w-[72px] bg-[#0F1115] border border-[#2E3342] rounded px-1 text-[10px] text-[#E8EAF0] focus:outline-none focus:border-[#F2B33D]"
                  >
                    <option value="">—</option>
                    {project.patterns.map((pat) => (
                      <option key={pat.id} value={pat.id}>{pat.name}</option>
                    ))}
                  </select>
                </div>
              );
            })}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {subMode === 'rack' && (
            <button
              onClick={() => setGraphOpen((g) => !g)}
              className={`h-8 md:h-7 px-2.5 rounded border text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                graphOpen
                  ? 'bg-[#222632] border-[#F2B33D]/60 text-[#F2B33D]'
                  : 'bg-[#14171D] border-[#2E3342] text-[#9AA1B2] hover:text-[#E8EAF0]'
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5 shrink-0" />
              <span>Graph</span>
            </button>
          )}

          <button
            onClick={() => setAddMenuOpen(true)}
            className="h-8 md:h-7 px-2.5 rounded bg-[#222632] hover:bg-[#2C3242] border border-[#2E3342] text-xs font-medium text-[#E8EAF0] flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5 text-[#F2B33D] shrink-0" />
            <span>Add</span>
          </button>
        </div>
      </div>

      {/* Main Content: Circular Ring View OR Responsive Sticky-Rail Channel Rack */}
      {subMode === 'ring' ? (
        <RingView store={store} />
      ) : (
        <div
          className={`flex-1 flex flex-col min-h-0 overflow-hidden transition-colors ${
            dragOverChannelId === 'root' ? 'ring-2 ring-inset ring-[#F2B33D]/60 bg-[#F2B33D]/5' : ''
          }`}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('application/x-jeangbeat-sound')) {
              e.preventDefault();
              setDragOverChannelId('root');
            }
          }}
          onDragLeave={() => setDragOverChannelId(null)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOverChannelId(null);
            const payload = parseDropPayload(e);
            if (payload) handleDropSoundOnChannelRack(payload);
          }}
        >
          {/* Scrollable Rack Area (Sticky Left Channel Rail + Horizontally Scrollable Steps) */}
          <div
            ref={rackScrollRef}
            onScroll={syncScrollFromRack}
            className="flex-1 overflow-auto [scrollbar-gutter:stable] relative"
          >
            <div className="min-w-full w-max">
              {/* Top Sticky Step Ruler */}
              <div className="sticky top-0 z-30 h-7 bg-[#14171D] border-b border-[#2E3342] flex items-center text-[10px] font-mono text-[#9AA1B2]">
                {/* Top-Left Corner (Pinned both vertically and horizontally) */}
                <div className="sticky left-0 z-40 w-[172px] md:w-[324px] h-full px-2 md:px-3 bg-[#14171D] border-r border-[#2E3342] flex items-center justify-between gap-1 shrink-0">
                  <select
                    value={pattern.id}
                    aria-label="Switch Active Pattern"
                    onChange={(e) =>
                      commitProject(
                        (p) => ({ ...p, currentPatternId: Number(e.target.value) }),
                        false
                      )
                    }
                    className="bg-transparent text-[11px] font-semibold text-[#F2B33D] md:text-[#E8EAF0]/90 focus:outline-none truncate max-w-[152px] md:max-w-[200px] cursor-pointer"
                  >
                    {project.patterns.map((pat) => (
                      <option key={pat.id} value={pat.id} className="bg-[#181B22] text-[#E8EAF0]">
                        {pat.name}
                      </option>
                    ))}
                  </select>
                  <span className="hidden md:inline text-[#9AA1B2]">MIXER</span>
                </div>

                {/* Step Numbers */}
                <div
                  className="flex-1 grid gap-1 px-2 md:px-3"
                  style={{
                    minWidth: `${stepGridMinWidth}px`,
                    gridTemplateColumns: `repeat(${pattern.lengthSteps}, minmax(30px, 1fr))`,
                  }}
                >
                  {Array.from({ length: pattern.lengthSteps }).map((_, s) => {
                    const isBeatStart = s % (pattern.stepTicks === 32 ? 3 : 4) === 0;
                    const isActive = s === activeStep;
                    return (
                      <div
                        key={s}
                        className={`text-center leading-none py-1 rounded-xs tabular-nums ${
                          isActive
                            ? 'bg-[#F2B33D] text-[#1A1400] font-bold'
                            : isBeatStart
                              ? 'text-[#E8EAF0] font-semibold'
                              : 'text-[#9AA1B2]/50'
                        }`}
                      >
                        {s + 1}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Channel Rows */}
              <div className="divide-y divide-[#222632]">
                {project.channels.map((ch) => {
                  const col = channelColor(ch.color);
                  const isSel = ch.id === selectedChannel?.id;
                  const notes = pattern.notes[ch.id] ?? [];
                  const melodic = isMelodicInstrument(ch.instrument);
                  const hasComplexRoll =
                    notes.length > 0 &&
                    (notes.some(
                      (n) =>
                        n.durationTicks < pattern.stepTicks ||
                        n.startTick % pattern.stepTicks !== 0 ||
                        n.slide ||
                        n.pitch !== defaultInstrumentPitch(ch.instrument)
                    ) ||
                      (melodic && notes.some((n) => n.durationTicks > pattern.stepTicks)));
                  const led = ledLevels[ch.id] ?? 0;

                  const rowBg =
                    dragOverChannelId === ch.id
                      ? 'bg-[#262116]'
                      : isSel
                        ? 'bg-[#181C25]'
                        : 'bg-[#12151B]';

                  return (
                    <div
                      key={ch.id}
                      onClick={() => setSelectedChannelId(ch.id)}
                      onDragOver={(e) => {
                        if (e.dataTransfer.types.includes('application/x-jeangbeat-sound')) {
                          e.preventDefault();
                          e.stopPropagation();
                          setDragOverChannelId(ch.id);
                        }
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setDragOverChannelId(null);
                        const payload = parseDropPayload(e);
                        if (payload) handleDropSoundOnChannelRack(payload, ch.id);
                      }}
                      className={`flex items-center transition-colors ${rowBg} ${
                        isRecording && isSel ? 'ring-2 ring-inset ring-[#E5484D] animate-pulse' : ''
                      }`}
                    >
                      {/* Sticky Left Channel Rail: Compact 172px on Mobile, Full 324px on Desktop */}
                      <div
                        className={`sticky left-0 z-20 w-[172px] md:w-[324px] px-1.5 md:px-3 py-1.5 border-r border-[#2E3342] flex items-center gap-1 md:gap-1.5 shrink-0 shadow-[4px_0_12px_rgba(0,0,0,0.35)] md:shadow-none ${rowBg}`}
                      >
                        {/* Live Audio Activity LED */}
                        <div
                          className="w-1.5 md:w-2 h-8 md:h-6 rounded-xs transition-opacity shrink-0"
                          style={{
                            backgroundColor: led > 0.05 ? col : '#262A36',
                            opacity: led > 0.05 ? 0.4 + led * 0.6 : 0.75,
                          }}
                        />

                        {/* Mute */}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            updateChannel(ch.id, { muted: !ch.muted });
                          }}
                          title="Mute channel"
                          className={`w-6 h-9 md:w-5 md:h-5 rounded-xs text-[10px] font-mono font-bold transition-colors shrink-0 ${
                            ch.muted
                              ? 'bg-[#262A36] text-[#9AA1B2]/50'
                              : 'bg-[#4CD964]/20 text-[#4CD964] border border-[#4CD964]/40'
                          }`}
                        >
                          M
                        </button>

                        {/* Desktop Solo + Pan/Vol Knobs (Mobile accesses these inside Channel Settings) */}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            updateChannel(ch.id, { solo: !ch.solo });
                          }}
                          title="Solo channel"
                          className={`hidden md:flex items-center justify-center w-5 h-5 rounded-xs text-[10px] font-mono font-bold transition-colors shrink-0 ${
                            ch.solo
                              ? 'bg-[#F2B33D] text-[#1A1400]'
                              : 'bg-[#1D212C] text-[#9AA1B2] hover:text-[#E8EAF0]'
                          }`}
                        >
                          S
                        </button>

                        <div className="hidden md:flex items-center gap-1 shrink-0">
                          <Knob
                            size={24}
                            value={ch.pan}
                            min={-1}
                            max={1}
                            defaultValue={0}
                            bipolar
                            accentColor="#3DD6C6"
                            ariaLabel={`${ch.name} Pan`}
                            ariaValueText={
                              Math.abs(ch.pan) < 0.01
                                ? 'Center'
                                : `${Math.round(Math.abs(ch.pan) * 100)}% ${ch.pan < 0 ? 'Left' : 'Right'}`
                            }
                            title={`Pan: ${Math.round(ch.pan * 100)}%`}
                            onChange={(v) => updateChannel(ch.id, { pan: v }, false)}
                          />
                          <Knob
                            size={24}
                            value={ch.volume}
                            min={0}
                            max={1}
                            defaultValue={0.8}
                            accentColor={col}
                            ariaLabel={`${ch.name} Volume`}
                            ariaValueText={`${Math.round(ch.volume * 100)}%`}
                            title={`Volume: ${Math.round(ch.volume * 100)}%`}
                            onChange={(v) => updateChannel(ch.id, { volume: v }, false)}
                          />
                        </div>

                        {/* Channel Name Button (Tap to Audition & Select) */}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedChannelId(ch.id);
                            audioEngine.triggerChannelLive(
                              ch,
                              defaultInstrumentPitch(ch.instrument),
                              105
                            );
                          }}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            setEditingChannelId(ch.id);
                          }}
                          title={`${ch.name} · Tap to audition · Open settings via gear icon`}
                          aria-label={`${ch.name}. Tap to audition and select; open settings with the gear icon.`}
                          className={`flex-1 min-w-0 h-9 md:h-8 px-1.5 md:px-2 rounded border text-left flex items-center justify-between gap-1 transition-colors ${
                            isSel
                              ? 'bg-[#222632] border-[#F2B33D]/70'
                              : 'bg-[#1B1F2A] border-[#2E3342] hover:border-[#3E4559]'
                          }`}
                        >
                          <div className="flex items-center gap-1 min-w-0">
                            <span
                              className="w-1 h-4 rounded-xs shrink-0"
                              style={{ backgroundColor: col }}
                            />
                            <span className="text-[11px] md:text-xs font-medium text-[#E8EAF0] truncate">
                              {ch.name}
                            </span>
                          </div>
                          <span className="hidden md:inline text-[9px] font-mono text-[#9AA1B2] uppercase shrink-0">
                            {ch.instrument.type === 'bass808'
                              ? '808'
                              : ch.instrument.type === 'sampler'
                                ? 'SMP'
                                : ch.instrument.type === 'synth'
                                  ? 'SYN'
                                  : 'DRM'}
                          </span>
                        </button>

                        {/* Settings Gear (Always visible for both mobile vol/pan/synth and desktop) */}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedChannelId(ch.id);
                            setEditingChannelId(ch.id);
                          }}
                          title="Channel & Instrument Settings"
                          aria-label={`Settings for ${ch.name}`}
                          className="w-7 h-9 md:w-6 md:h-7 rounded flex items-center justify-center text-[#9AA1B2] hover:text-[#F2B33D] hover:bg-[#222632] shrink-0"
                        >
                          <Sliders className="w-3.5 h-3.5" />
                        </button>

                        {/* Desktop Piano Roll & Mixer Insert Box */}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedChannelId(ch.id);
                            setActiveView('pianoroll');
                          }}
                          title="Open in Piano Roll"
                          className="hidden md:flex w-6 h-7 rounded items-center justify-center text-[#9AA1B2] hover:text-[#3DD6C6] hover:bg-[#222632] shrink-0"
                        >
                          <Music2 className="w-3.5 h-3.5" />
                        </button>

                        <select
                          value={ch.mixerTrack}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            const ins = Number(e.target.value);
                            updateChannel(ch.id, { mixerTrack: ins });
                            setSelectedMixerTrack(ins);
                          }}
                          title="Target Mixer Insert Track"
                          className="hidden md:block w-10 h-7 bg-[#0F1115] border border-[#2E3342] rounded text-center font-mono tabular-nums text-[11px] font-semibold text-[#F2B33D] focus:outline-none focus:border-[#F2B33D] shrink-0"
                        >
                          <option value={0}>M</option>
                          {Array.from({ length: 24 }, (_, i) => i + 1).map((idx) => (
                            <option key={idx} value={idx}>
                              {String(idx).padStart(2, '0')}
                            </option>
                          ))}
                        </select>

                        {/* Context Menu Button (Always visible on mobile & desktop for quick Delete / Clone / Reorder) */}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setOpenMenuChannelId(ch.id);
                          }}
                          title="Channel Options (Delete, Clone, Fill, Move)"
                          aria-label={`More options for ${ch.name}`}
                          className="flex w-7 h-9 md:w-6 md:h-7 rounded items-center justify-center text-[#9AA1B2] hover:text-[#E8EAF0] hover:bg-[#222632] shrink-0"
                        >
                          <MoreVertical className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {/* Right Step Grid OR Mini Piano Roll Preview */}
                      <div
                        className="flex-1 py-1.5 px-2 md:px-3"
                        style={{ minWidth: `${stepGridMinWidth}px` }}
                      >
                        {hasComplexRoll ? (
                          <div
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedChannelId(ch.id);
                              setActiveView('pianoroll');
                            }}
                            title="Tap to edit melody in Piano Roll"
                            className="w-full h-10 md:h-9 bg-[#14171D] border border-[#2E3342] hover:border-[#F2B33D]/60 rounded relative overflow-hidden cursor-pointer group"
                          >
                            <div className="absolute inset-0 flex pointer-events-none">
                              {Array.from({ length: Math.ceil(pattern.lengthSteps / 4) }).map(
                                (_, b) => (
                                  <div
                                    key={b}
                                    className={`flex-1 border-r border-[#262A36] ${
                                      b % 2 === 1 ? 'bg-[#1B1F2A]/35' : ''
                                    }`}
                                  />
                                )
                              )}
                            </div>
                            {(() => {
                              const pitches = notes.map((n) => n.pitch);
                              const minP = Math.min(...pitches) - 2;
                              const maxP = Math.max(...pitches) + 2;
                              const span = Math.max(8, maxP - minP);
                              return notes.map((n) => {
                                const leftPct = (n.startTick / totalPatternTicks) * 100;
                                const widthPct = Math.max(
                                  1.5,
                                  (n.durationTicks / totalPatternTicks) * 100
                                );
                                const topPct = ((maxP - n.pitch) / span) * 76 + 8;
                                return (
                                  <div
                                    key={n.id}
                                    className="absolute h-1.5 rounded-xs"
                                    style={{
                                      left: `${leftPct}%`,
                                      width: `${widthPct}%`,
                                      top: `${topPct}%`,
                                      backgroundColor: col,
                                      opacity: n.slide ? 0.7 : 0.95,
                                    }}
                                  />
                                );
                              });
                            })()}
                            {isPlaying && playMode === 'PAT' && (
                              <div
                                className="absolute top-0 bottom-0 w-0.5 bg-white/80 pointer-events-none"
                                style={{
                                  left: `${((playheadTick % totalPatternTicks) / totalPatternTicks) * 100}%`,
                                }}
                              />
                            )}
                            <span className="absolute right-2 top-1 text-[10px] font-medium text-[#E8EAF0]/80 bg-[#0F1115]/80 px-1.5 rounded">
                              Piano Roll
                            </span>
                          </div>
                        ) : (
                          <div
                            className="grid gap-1"
                            style={{
                              gridTemplateColumns: `repeat(${pattern.lengthSteps}, minmax(30px, 1fr))`,
                            }}
                          >
                            {Array.from({ length: pattern.lengthSteps }).map((_, stepIdx) => {
                              const on = hasStepAt(ch.id, stepIdx);
                              const note = on ? getStepNote(ch.id, stepIdx) : null;
                              const groupSize = pattern.stepTicks === 32 ? 3 : 4;
                              const isOddGroup = Math.floor(stepIdx / groupSize) % 2 === 1;
                              const isHead = stepIdx === activeStep;

                              return (
                                <button
                                  key={stepIdx}
                                  aria-pressed={on}
                                  aria-label={`${ch.name}, step ${stepIdx + 1}${on ? `, velocity ${note?.velocity ?? 100}` : ', off'}`}
                                  onPointerDown={(e) => {
                                    // Mouse supports instant press + drag-paint; touch uses onClick so horizontal scrolling never misfires steps!
                                    if (e.pointerType !== 'mouse') return;
                                    e.stopPropagation();
                                    setSelectedChannelId(ch.id);
                                    const turnOn = e.button === 2 ? false : !on;
                                    paintStateRef.current = { channelId: ch.id, turnOn };
                                    setStepExplicit(ch.id, stepIdx, turnOn);
                                    if (turnOn && !isPlaying) {
                                      audioEngine.triggerChannelLive(
                                        ch,
                                        defaultInstrumentPitch(ch.instrument),
                                        100
                                      );
                                    }
                                  }}
                                  onClick={(e) => {
                                    // Touch/pen clean tap toggle (mouse already handled in onPointerDown)
                                    if ((e.nativeEvent as PointerEvent).pointerType === 'mouse') return;
                                    e.stopPropagation();
                                    setSelectedChannelId(ch.id);
                                    const turnOn = !on;
                                    setStepExplicit(ch.id, stepIdx, turnOn);
                                    if (turnOn && !isPlaying) {
                                      audioEngine.triggerChannelLive(
                                        ch,
                                        defaultInstrumentPitch(ch.instrument),
                                        100
                                      );
                                    }
                                  }}
                                  onPointerEnter={(e) => {
                                    if (
                                      e.pointerType === 'mouse' &&
                                      paintStateRef.current?.channelId === ch.id
                                    ) {
                                      setStepExplicit(
                                        ch.id,
                                        stepIdx,
                                        paintStateRef.current.turnOn
                                      );
                                    }
                                  }}
                                  onContextMenu={(e) => {
                                    e.preventDefault();
                                    setStepExplicit(ch.id, stepIdx, false);
                                  }}
                                  className={`h-10 md:h-9 rounded-sm border relative transition-all ${
                                    isHead ? 'ring-1 ring-white/80' : ''
                                  }`}
                                  style={{
                                    backgroundColor: on
                                      ? col
                                      : isOddGroup
                                        ? '#2E3444'
                                        : '#222632',
                                    borderColor: on ? '#FFFFFF40' : '#353B4C',
                                    opacity: on
                                      ? 0.55 + ((note?.velocity ?? 100) / 127) * 0.45
                                      : 1,
                                  }}
                                >
                                  {isHead && (
                                    <span className="absolute inset-x-1 bottom-0.5 h-0.5 rounded-full bg-white" />
                                  )}
                                  {on && (
                                    <span
                                      aria-hidden="true"
                                      className="absolute top-1 right-0.5 bottom-1 w-[2px] overflow-hidden rounded-full bg-black/25 pointer-events-none"
                                    >
                                      <span
                                        className="absolute bottom-0 left-0 right-0 rounded-full bg-white/90"
                                        style={{ height: `${Math.max(8, ((note?.velocity ?? 100) / 127) * 100)}%` }}
                                      />
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Synchronized FL-Style Per-Step Graph Editor */}
          {graphOpen && selectedChannel && (
            <div className="h-32 md:h-36 bg-[#14171D] border-t border-[#2E3342] flex flex-col shrink-0">
              <div className="h-8 px-2.5 md:px-3 border-b border-[#262A36] flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-1.5 text-xs min-w-0">
                  <span
                    className="w-2 h-2 rounded-xs shrink-0"
                    style={{ backgroundColor: channelColor(selectedChannel.color) }}
                  />
                  <span className="font-semibold text-[#E8EAF0] truncate">
                    Graph · {selectedChannel.name}
                  </span>
                </div>
                <div className="flex items-center gap-1 bg-[#0F1115] p-0.5 rounded border border-[#2E3342] shrink-0">
                  {(['velocity', 'pan', 'finePitch'] as GraphMode[]).map((m) => (
                    <button
                      key={m}
                      onClick={() => setGraphMode(m)}
                      className={`px-2 py-0.5 rounded-sm text-[11px] font-medium transition-colors whitespace-nowrap ${
                        graphMode === m
                          ? 'bg-[#F2B33D] text-[#1A1400] font-semibold'
                          : 'text-[#9AA1B2] hover:text-[#E8EAF0]'
                      }`}
                    >
                      {m === 'velocity' ? 'Vel' : m === 'pan' ? 'Pan' : 'Pitch'}
                    </button>
                  ))}
                </div>
              </div>

              {/* Scroll-Synced Graph Bar Container */}
              <div
                ref={graphScrollRef}
                onScroll={syncScrollFromGraph}
                className="flex-1 overflow-x-auto overflow-y-hidden [scrollbar-gutter:stable]"
              >
                <div className="min-w-full w-max h-full flex items-stretch">
                  {/* Sticky Left Scale Labels (exact same width as Channel Rail!) */}
                  <div className="sticky left-0 z-10 w-[172px] md:w-[324px] shrink-0 bg-[#14171D] border-r border-[#2E3342] px-2.5 md:px-3 py-1.5 flex flex-col justify-between text-[10px] font-mono text-[#9AA1B2]">
                    <span>
                      {graphMode === 'velocity' ? '127' : graphMode === 'pan' ? 'R +100' : '+100c'}
                    </span>
                    <span>{graphMode === 'velocity' ? '64' : 'Center'}</span>
                    <span>
                      {graphMode === 'velocity' ? '0' : graphMode === 'pan' ? 'L -100' : '-100c'}
                    </span>
                  </div>

                  {/* Step-Aligned Bars */}
                  <div
                    className="flex-1 grid gap-1 px-2 md:px-3 py-1.5"
                    style={{
                      minWidth: `${stepGridMinWidth}px`,
                      gridTemplateColumns: `repeat(${pattern.lengthSteps}, minmax(30px, 1fr))`,
                    }}
                  >
                    {Array.from({ length: pattern.lengthSteps }).map((_, s) => {
                      const note = getStepNote(selectedChannel.id, s);
                      const col = channelColor(selectedChannel.color);
                      const norm = note
                        ? graphMode === 'velocity'
                          ? note.velocity / 127
                          : graphMode === 'pan'
                            ? (note.pan + 1) / 2
                            : (note.finePitch + 100) / 200
                        : 0;

                      return (
                        <div
                          key={s}
                          onPointerDown={(e) => {
                            e.currentTarget.setPointerCapture(e.pointerId);
                            handleGraphBarEdit(s, e);
                          }}
                          onPointerMove={(e) => {
                            if (e.buttons === 1) handleGraphBarEdit(s, e);
                          }}
                          className="bg-[#0F1115] border border-[#262A36] rounded-xs relative cursor-ns-resize overflow-hidden touch-none"
                        >
                          {graphMode !== 'velocity' && (
                            <div className="absolute inset-x-0 top-1/2 h-px bg-[#2E3342]" />
                          )}
                          {note && (
                            <div
                              className="absolute inset-x-1 bottom-0 rounded-t-xs transition-all"
                              style={{
                                height: `${Math.max(8, Math.round(norm * 100))}%`,
                                backgroundColor: col,
                                opacity: 0.85,
                              }}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Bottom-Sheet / Centered Modal for Add Channel */}
      {addMenuOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setAddMenuOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-xs bg-[#181B22] border-t sm:border border-[#2E3342] rounded-t-2xl sm:rounded-xl shadow-2xl overflow-hidden pb-safe"
          >
            <div className="px-4 py-3 bg-[#14171D] border-b border-[#2E3342] flex items-center justify-between">
              <span className="text-xs font-semibold text-[#E8EAF0]">Add Instrument Channel</span>
              <button
                onClick={() => setAddMenuOpen(false)}
                className="w-8 h-8 rounded flex items-center justify-center text-[#9AA1B2] hover:text-[#E8EAF0]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-2.5 space-y-1">
              <button
                onClick={() => addQuickInstrument('kick')}
                className="w-full h-11 sm:h-10 px-3 rounded-md text-left text-xs font-medium text-[#E8EAF0] hover:bg-[#222632]"
              >
                Drum Synthesizer (Kick / Snare / Hats)
              </button>
              <button
                onClick={() => addQuickInstrument('808')}
                className="w-full h-11 sm:h-10 px-3 rounded-md text-left text-xs font-medium text-[#4CD964] hover:bg-[#222632]"
              >
                808 Glide Sub-Bass
              </button>
              <button
                onClick={() => addQuickInstrument('synth')}
                className="w-full h-11 sm:h-10 px-3 rounded-md text-left text-xs font-medium text-[#FF6FB1] hover:bg-[#222632]"
              >
                Dual-Osc Subtractive Synth
              </button>
              <div className="my-1 border-t border-[#2E3342]" />
              <button
                onClick={() => addQuickInstrument('chhing')}
                className="w-full h-11 sm:h-10 px-3 rounded-md text-left text-xs font-medium text-[#F2B33D] hover:bg-[#222632]"
              >
                Khmer Chhing Cymbal
              </button>
              <button
                onClick={() => addQuickInstrument('skor')}
                className="w-full h-11 sm:h-10 px-3 rounded-md text-left text-xs font-medium text-[#FF8A3D] hover:bg-[#222632]"
              >
                Khmer Skor Hand Drum
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Channel Action Sheet / Popover Modal */}
      {activeMenuChannel && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setOpenMenuChannelId(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-xs bg-[#181B22] border-t sm:border border-[#2E3342] rounded-t-2xl sm:rounded-xl shadow-2xl overflow-hidden pb-safe"
          >
            <div className="px-4 py-3 bg-[#14171D] border-b border-[#2E3342] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span
                  className="w-2.5 h-5 rounded-xs"
                  style={{ backgroundColor: channelColor(activeMenuChannel.color) }}
                />
                <span className="text-xs font-semibold text-[#E8EAF0]">
                  {activeMenuChannel.name}
                </span>
              </div>
              <button
                onClick={() => setOpenMenuChannelId(null)}
                className="w-7 h-7 rounded flex items-center justify-center text-[#9AA1B2] hover:text-[#E8EAF0]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 space-y-2">
              <div className="flex items-center justify-between gap-1.5 pb-2 border-b border-[#2E3342]">
                {JB_COLORS.channels.map((cHex, cIdx) => (
                  <button
                    key={cHex}
                    onClick={() => {
                      updateChannel(activeMenuChannel.id, { color: cIdx });
                      setOpenMenuChannelId(null);
                    }}
                    className={`w-6 h-6 rounded-xs ${
                      activeMenuChannel.color === cIdx ? 'ring-2 ring-white' : ''
                    }`}
                    style={{ backgroundColor: cHex }}
                  />
                ))}
              </div>
              <button
                onClick={() => {
                  commitProject((p) => fillChannelEveryNSteps(p, activeMenuChannel.id, 2));
                  setOpenMenuChannelId(null);
                }}
                className="w-full h-9 px-3 rounded text-left text-xs text-[#E8EAF0] hover:bg-[#222632]"
              >
                Fill each 2 steps
              </button>
              <button
                onClick={() => {
                  commitProject((p) => fillChannelEveryNSteps(p, activeMenuChannel.id, 4));
                  setOpenMenuChannelId(null);
                }}
                className="w-full h-9 px-3 rounded text-left text-xs text-[#E8EAF0] hover:bg-[#222632]"
              >
                Fill each 4 steps
              </button>
              <button
                onClick={() => {
                  commitProject((p) => humanizeChannelNotes(p, activeMenuChannel.id, 0.32));
                  setOpenMenuChannelId(null);
                  showToast(`Humanized "${activeMenuChannel.name}" velocity groove`);
                }}
                className="w-full h-9 px-3 rounded text-left text-xs text-[#F2B33D] hover:bg-[#222632] flex items-center gap-2"
              >
                <Sparkles className="w-3.5 h-3.5 text-[#F2B33D]" />
                <span>Humanize velocity</span>
              </button>
              <button
                onClick={() => {
                  commitProject((p) =>
                    updatePatternNotes(p, pattern.id, activeMenuChannel.id, [])
                  );
                  setOpenMenuChannelId(null);
                }}
                className="w-full h-9 px-3 rounded text-left text-xs text-[#E8EAF0] hover:bg-[#222632] flex items-center gap-2"
              >
                <Eraser className="w-3.5 h-3.5 text-[#9AA1B2]" />
                <span>Clear steps</span>
              </button>
              <div className="border-t border-[#2E3342] pt-1 space-y-1">
                <button
                  onClick={() => cloneChannel(activeMenuChannel)}
                  className="w-full h-9 px-3 rounded text-left text-xs text-[#E8EAF0] hover:bg-[#222632] flex items-center gap-2"
                >
                  <Copy className="w-3.5 h-3.5 text-[#9AA1B2]" />
                  <span>Clone channel</span>
                </button>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    onClick={() => moveChannel(activeMenuChannel.id, -1)}
                    className="h-9 px-3 rounded bg-[#14171D] hover:bg-[#222632] text-xs text-[#E8EAF0] flex items-center justify-center gap-1.5"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                    <span>Up</span>
                  </button>
                  <button
                    onClick={() => moveChannel(activeMenuChannel.id, 1)}
                    className="h-9 px-3 rounded bg-[#14171D] hover:bg-[#222632] text-xs text-[#E8EAF0] flex items-center justify-center gap-1.5"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                    <span>Down</span>
                  </button>
                </div>
                <button
                  onClick={() => deleteChannel(activeMenuChannel.id)}
                  className="w-full h-9 px-3 rounded text-left text-xs text-[#E5484D] hover:bg-[#2A1417] flex items-center gap-2"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete channel</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
