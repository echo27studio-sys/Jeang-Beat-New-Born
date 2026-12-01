import React, { useEffect, useRef, useState } from 'react';
import {
  Plus,
  Trash2,
  Power,
  Send as SendIcon,
  Sliders,
  ArrowUp,
  ArrowDown,
  Activity,
  SlidersHorizontal,
} from 'lucide-react';
import {
  EFFECT_DEFINITIONS,
  EFFECT_SLOTS,
  EffectSlot,
  EffectType,
  FADER_UNITY,
  MixerTrack,
  channelColor,
  faderDb,
} from '../model/types';
import { createEffectSlot, wouldCreateSendLoop } from '../model/operations';
import { BrowserDragPayload, StudioStore } from '../store/useStudioStore';
import { Knob } from './ui/Knob';
import { StereoMeter } from './ui/Meter';
import { computeEqMagnitudeDb } from '../audio/mixerGraph';
import { audioEngine } from '../audio/audioEngine';

interface MixerProps {
  store: StudioStore;
}

const ALL_EFFECT_TYPES: EffectType[] = [
  'EQ',
  'COMPRESSOR',
  'LIMITER',
  'SOFT_CLIPPER',
  'REVERB',
  'DELAY',
  'SATURATOR',
  'FILTER',
];

const EQ_MIN_F = 30;
const EQ_MAX_F = 18000;

const SidechainReductionReadout: React.FC<{
  active: boolean;
  trackIndex: number;
}> = React.memo(({ active, trackIndex }) => {
  const [reduction, setReduction] = useState(0);

  useEffect(() => {
    if (!active) {
      setReduction(0);
      return;
    }

    let raf = 0;
    let lastUpdate = 0;
    const loop = (now: number) => {
      if (now - lastUpdate >= 100) {
        const next = audioEngine.getSidechainReduction(trackIndex);
        setReduction((previous) =>
          Math.abs(previous - next) < 0.02 && (next !== 0 || previous === 0)
            ? previous
            : next
        );
        lastUpdate = now;
      }
      raf = requestAnimationFrame(loop);
    };

    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [active, trackIndex]);

  return (
    <>
      <div className="flex justify-between text-[10px] font-mono text-[#9AA1B2]">
        <span>Sidechain Ducking</span>
        <span className="text-[#3DD6C6] tabular-nums">-{Math.round(reduction * 18)} dB</span>
      </div>
      <div className="h-2 bg-[#0A0C10] rounded-xs border border-[#262A36] overflow-hidden">
        <div
          className="h-full bg-[#3DD6C6] transition-all duration-75"
          style={{ width: `${Math.min(100, reduction * 115)}%` }}
        />
      </div>
    </>
  );
});

function freqToNorm(f: number): number {
  return Math.log(f / EQ_MIN_F) / Math.log(EQ_MAX_F / EQ_MIN_F);
}
function normToFreq(n: number): number {
  return EQ_MIN_F * Math.pow(EQ_MAX_F / EQ_MIN_F, Math.max(0, Math.min(1, n)));
}

const InteractiveEqCurve: React.FC<{
  params: number[];
  onChangeParams: (next: number[]) => void;
}> = ({ params, onChangeParams }) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragBandRef = useRef<'low' | 'mid' | 'high' | null>(null);

  const w = 300;
  const h = 112;

  const points: string[] = [];
  for (let i = 0; i <= 75; i++) {
    const xNorm = i / 75;
    const freq = normToFreq(xNorm);
    const db = computeEqMagnitudeDb(freq, params);
    const x = xNorm * w;
    const y = h / 2 - (db / 14) * (h / 2 - 8);
    points.push(`${x.toFixed(1)},${Math.max(4, Math.min(h - 4, y)).toFixed(1)}`);
  }

  const handles: {
    id: 'low' | 'mid' | 'high';
    fIdx: number;
    gIdx: number;
    color: string;
    label: string;
  }[] = [
    { id: 'low', fIdx: 0, gIdx: 1, color: '#F2B33D', label: 'L' },
    { id: 'mid', fIdx: 2, gIdx: 3, color: '#3DD6C6', label: 'M' },
    { id: 'high', fIdx: 5, gIdx: 6, color: '#5B8CFF', label: 'H' },
  ];

  const handleMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const band = dragBandRef.current;
    if (!band || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const freq = Math.round(normToFreq(nx));
    const gain = Number((((0.5 - ny) * 2) * 12).toFixed(1));

    const next = [...params];
    if (band === 'low') {
      next[0] = Math.max(40, Math.min(350, freq));
      next[1] = Math.max(-12, Math.min(12, gain));
    } else if (band === 'mid') {
      next[2] = Math.max(300, Math.min(5000, freq));
      next[3] = Math.max(-12, Math.min(12, gain));
    } else {
      next[5] = Math.max(3000, Math.min(16000, freq));
      next[6] = Math.max(-12, Math.min(12, gain));
    }
    onChangeParams(next);
  };

  return (
    <div className="bg-[#0A0C10] border border-[#2E3342] rounded p-1.5 select-none">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${w} ${h}`}
        onPointerMove={handleMove}
        onPointerUp={() => {
          dragBandRef.current = null;
        }}
        className="w-full h-28 overflow-visible touch-none"
      >
        <line x1={0} y1={h / 2} x2={w} y2={h / 2} stroke="#353B4C" strokeDasharray="3 3" />
        {[100, 1000, 10000].map((f) => {
          const x = freqToNorm(f) * w;
          return (
            <g key={f}>
              <line x1={x} y1={0} x2={x} y2={h} stroke="#1F2430" />
              <text
                x={x + 2}
                y={h - 3}
                fill="#9AA1B2"
                fontSize="8"
                fontFamily="JetBrains Mono, monospace"
              >
                {f >= 1000 ? `${f / 1000}k` : `${f}`}
              </text>
            </g>
          );
        })}

        <polygon
          points={`0,${h / 2} ${points.join(' ')} ${w},${h / 2}`}
          fill="#F2B33D"
          fillOpacity={0.14}
        />
        <polyline
          points={points.join(' ')}
          fill="none"
          stroke="#F2B33D"
          strokeWidth="2"
          strokeLinejoin="round"
        />

        {handles.map((band) => {
          const x = freqToNorm(params[band.fIdx] ?? 1000) * w;
          const y = h / 2 - ((params[band.gIdx] ?? 0) / 14) * (h / 2 - 8);
          return (
            <g
              key={band.id}
              onPointerDown={(e) => {
                e.stopPropagation();
                (e.currentTarget.ownerSVGElement as SVGSVGElement).setPointerCapture(e.pointerId);
                dragBandRef.current = band.id;
              }}
              className="cursor-move"
            >
              <circle cx={x} cy={y} r="9" fill={band.color} stroke="#0F1115" strokeWidth="1.5" />
              <text
                x={x}
                y={y + 0.5}
                textAnchor="middle"
                dominantBaseline="central"
                fill="#0F1115"
                fontSize="8"
                fontWeight="700"
                fontFamily="JetBrains Mono, monospace"
              >
                {band.label}
              </text>
            </g>
          );
        })}
      </svg>
      <div className="flex justify-between text-[10px] font-mono tabular-nums text-[#9AA1B2] px-1 pt-0.5">
        <span>L: {Math.round(params[0] ?? 100)}Hz ({(params[1] ?? 0).toFixed(1)}dB)</span>
        <span>M: {Math.round(params[2] ?? 1200)}Hz ({(params[3] ?? 0).toFixed(1)}dB)</span>
        <span>H: {Math.round(params[5] ?? 8000)}Hz ({(params[6] ?? 0).toFixed(1)}dB)</span>
      </div>
    </div>
  );
};

export const Mixer: React.FC<MixerProps> = ({ store }) => {
  const {
    project,
    commitProject,
    selectedMixerTrack,
    setSelectedMixerTrack,
    isPlaying,
    handleDropSoundOnMixerTrack,
    showToast,
  } = store;

  const [mobilePane, setMobilePane] = useState<'faders' | 'fx'>('faders');
  const [addFxOpen, setAddFxOpen] = useState(false);
  const [expandedSlotId, setExpandedSlotId] = useState<number | null>(null);
  const [dragOverInsert, setDragOverInsert] = useState<number | null>(null);
  const addFxMenuRef = useRef<HTMLDivElement | null>(null);

  const selectedTrack =
    project.mixer.tracks.find((t) => t.index === selectedMixerTrack) ??
    project.mixer.tracks[0];

  useEffect(() => {
    setExpandedSlotId(selectedTrack?.effects[0]?.id ?? null);
  }, [selectedTrack?.index]);

  useEffect(() => {
    if (!addFxOpen) return;
    const onDocDown = (e: PointerEvent) => {
      if (addFxMenuRef.current && !addFxMenuRef.current.contains(e.target as Node)) {
        setAddFxOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDocDown);
    return () => document.removeEventListener('pointerdown', onDocDown);
  }, [addFxOpen]);

  if (!selectedTrack) return null;

  const updateTrack = (
    index: number,
    updater: (t: MixerTrack) => MixerTrack,
    record = true
  ) => {
    commitProject(
      (prev) => ({
        ...prev,
        mixer: {
          ...prev.mixer,
          tracks: prev.mixer.tracks.map((t) => (t.index === index ? updater(t) : t)),
        },
      }),
      record
    );
  };

  const addEffect = (type: EffectType) => {
    if (selectedTrack.effects.length >= EFFECT_SLOTS) {
      showToast('Max 10 effect slots per insert', 'error');
      return;
    }
    const newSlotId = project.nextId;
    const slot = createEffectSlot(newSlotId, type);
    commitProject((prev) => ({
      ...prev,
      nextId: prev.nextId + 1,
      mixer: {
        ...prev.mixer,
        tracks: prev.mixer.tracks.map((t) =>
          t.index === selectedTrack.index
            ? { ...t, effects: [...t.effects, slot] }
            : t
        ),
      },
    }));
    setExpandedSlotId(newSlotId);
    setAddFxOpen(false);
    showToast(`Added ${EFFECT_DEFINITIONS[type].label} to ${selectedTrack.name}`);
  };

  const updateSlot = (slotId: number, updater: (s: EffectSlot) => EffectSlot, record = true) => {
    updateTrack(
      selectedTrack.index,
      (t) => ({
        ...t,
        effects: t.effects.map((s) => (s.id === slotId ? updater(s) : s)),
      }),
      record
    );
  };

  const removeSlot = (slotId: number) => {
    updateTrack(selectedTrack.index, (t) => ({
      ...t,
      effects: t.effects.filter((s) => s.id !== slotId),
    }));
  };

  const moveSlot = (slotId: number, dir: -1 | 1) => {
    updateTrack(selectedTrack.index, (t) => {
      const idx = t.effects.findIndex((s) => s.id === slotId);
      const target = idx + dir;
      if (idx < 0 || target < 0 || target >= t.effects.length) return t;
      const copy = [...t.effects];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return { ...t, effects: copy };
    });
  };

  const toggleOrSetSend = (targetInsert: number, level: number) => {
    if (selectedTrack.index === 0) return;
    if (level > 0 && wouldCreateSendLoop(project.mixer, selectedTrack.index, targetInsert)) {
      showToast('Send blocked to prevent audio feedback loop', 'error');
      return;
    }
    updateTrack(
      selectedTrack.index,
      (t) => {
        const filtered = t.sends.filter((s) => s.target !== targetInsert);
        return {
          ...t,
          sends: level > 0.005 ? [...filtered, { target: targetInsert, level }] : filtered,
        };
      },
      false
    );
  };

  const masterTrack = project.mixer.tracks[0];
  const insertTracks = project.mixer.tracks.slice(1);

  const renderStrip = (track: MixerTrack) => {
    const isSel = track.index === selectedTrack.index;
    const isMaster = track.index === 0;
    const accent = track.color >= 0 ? channelColor(track.color) : '#5B8CFF';
    const isDrop = dragOverInsert === track.index;

    return (
      <div
        key={track.index}
        onClick={() => setSelectedMixerTrack(track.index)}
        onDragOver={(e) => {
          if (!isMaster && e.dataTransfer.types.includes('application/x-jeangbeat-sound')) {
            e.preventDefault();
            setDragOverInsert(track.index);
          }
        }}
        onDragLeave={() => setDragOverInsert(null)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOverInsert(null);
          try {
            const raw = e.dataTransfer.getData('application/x-jeangbeat-sound');
            if (!raw) return;
            const payload = JSON.parse(raw) as BrowserDragPayload;
            handleDropSoundOnMixerTrack(payload, track.index);
          } catch {
            // ignore
          }
        }}
        className={`w-[78px] shrink-0 h-full overflow-y-auto no-scrollbar flex flex-col items-center py-2 px-1.5 border-r border-[#262A36] cursor-pointer transition-colors select-none ${
          isDrop
            ? 'bg-[#F2B33D]/20 ring-1 ring-inset ring-[#F2B33D]'
            : isSel
              ? 'bg-[#1D222E]'
              : isMaster
                ? 'bg-[#161922]'
                : 'bg-[#12151B] hover:bg-[#171B24]'
        }`}
      >
        <div
          className="w-full h-1.5 rounded-xs mb-1.5 shrink-0"
          style={{ backgroundColor: isMaster ? '#F2B33D' : accent }}
        />
        <span className="text-[10px] font-mono font-bold text-[#9AA1B2] tabular-nums">
          {isMaster ? 'MST' : String(track.index).padStart(2, '0')}
        </span>
        <span className="w-full text-center text-[11px] font-semibold text-[#E8EAF0] truncate mt-0.5 mb-1.5">
          {track.name}
        </span>

        {/* FX Jump Button (tapping on mobile jumps directly to FX Inspector!) */}
        <button
          onClick={(e) => {
            e.stopPropagation();
            setSelectedMixerTrack(track.index);
            setMobilePane('fx');
          }}
          title="Open FX Rack for this track"
          className="w-full h-5 mb-2 rounded-xs bg-[#0F1115] border border-[#262A36] hover:border-[#F2B33D]/60 flex items-center justify-center gap-1 text-[9px] font-mono text-[#9AA1B2]"
        >
          <span>FX</span>
          <span className={track.effects.length > 0 ? 'text-[#F2B33D] font-bold' : ''}>
            {track.effects.length}
          </span>
        </button>

        {/* Pan Knob */}
        <div className="mb-1.5" onClick={(e) => e.stopPropagation()}>
          <Knob
            size={28}
            value={track.pan}
            min={-1}
            max={1}
            defaultValue={0}
            bipolar
            accentColor="#3DD6C6"
            ariaLabel={`${track.name} Pan`}
            ariaValueText={
              Math.abs(track.pan) < 0.01
                ? 'Center'
                : `${Math.round(Math.abs(track.pan) * 100)}% ${track.pan < 0 ? 'Left' : 'Right'}`
            }
            title={`Pan: ${Math.round(track.pan * 100)}%`}
            onChange={(v) => updateTrack(track.index, (t) => ({ ...t, pan: v }), false)}
          />
        </div>

        {/* Stereo Meter + Vertical Fader */}
        <div
          className="flex-1 min-h-[120px] flex items-center justify-center gap-2 w-full py-1"
          onClick={(e) => e.stopPropagation()}
        >
          <StereoMeter trackIndex={track.index} height={138} width={14} />

          <div
            className="h-[138px] w-8 relative flex items-center justify-center cursor-ns-resize touch-none"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              const rect = e.currentTarget.getBoundingClientRect();
              const applyY = (clientY: number) => {
                const norm = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / rect.height));
                updateTrack(track.index, (t) => ({ ...t, volume: norm }), false);
              };
              applyY(e.clientY);
              const onMove = (ev: PointerEvent) => applyY(ev.clientY);
              const onUp = () => {
                window.removeEventListener('pointermove', onMove);
                window.removeEventListener('pointerup', onUp);
              };
              window.addEventListener('pointermove', onMove);
              window.addEventListener('pointerup', onUp);
            }}
            onDoubleClick={() =>
              updateTrack(track.index, (t) => ({ ...t, volume: FADER_UNITY }))
            }
            title="Drag fader · Double-click for 0.0 dB unity"
          >
            <div className="w-1 h-full bg-[#0A0C10] rounded-full border border-[#2E3342]" />
            <div
              className="absolute w-4 h-px bg-[#F2B33D]/60 pointer-events-none"
              style={{ bottom: `${FADER_UNITY * 100}%` }}
            />
            <div
              className="absolute w-6 h-4 rounded-xs bg-[#2A3040] border border-[#E8EAF0]/40 shadow flex items-center justify-center pointer-events-none"
              style={{ bottom: `calc(${track.volume * 100}% - 8px)` }}
            >
              <div className="w-4 h-0.5 bg-[#F2B33D]" />
            </div>
          </div>
        </div>

        <span className="font-mono tabular-nums text-[10px] text-[#9AA1B2] mt-1 mb-1.5">
          {faderDb(track.volume)} dB
        </span>

        <div
          className="flex items-center gap-1 w-full justify-center"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => updateTrack(track.index, (t) => ({ ...t, muted: !t.muted }))}
            className={`flex-1 h-7 md:h-6 rounded-xs text-[10px] font-mono font-bold ${
              track.muted
                ? 'bg-[#262A36] text-[#9AA1B2]/50'
                : 'bg-[#4CD964]/20 text-[#4CD964] border border-[#4CD964]/40'
            }`}
          >
            M
          </button>
          {!isMaster && (
            <button
              onClick={() => updateTrack(track.index, (t) => ({ ...t, solo: !t.solo }))}
              className={`flex-1 h-7 md:h-6 rounded-xs text-[10px] font-mono font-bold ${
                track.solo
                  ? 'bg-[#F2B33D] text-[#1A1400]'
                  : 'bg-[#1D212C] text-[#9AA1B2] hover:text-[#E8EAF0]'
              }`}
            >
              S
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-col lg:flex-row h-full bg-[#0F1115] overflow-hidden">
      {/* Mobile / Tablet Pane Switcher (< lg) */}
      <div className="lg:hidden h-11 px-2.5 bg-[#181B22] border-b border-[#2E3342] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center bg-[#0F1115] border border-[#2E3342] rounded p-0.5">
          <button
            onClick={() => setMobilePane('faders')}
            className={`h-7 px-3 rounded-sm text-xs font-medium flex items-center gap-1.5 whitespace-nowrap ${
              mobilePane === 'faders'
                ? 'bg-[#F2B33D] text-[#1A1400] font-semibold'
                : 'text-[#9AA1B2]'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Faders</span>
          </button>
          <button
            onClick={() => setMobilePane('fx')}
            className={`h-7 px-3 rounded-sm text-xs font-medium flex items-center gap-1.5 whitespace-nowrap ${
              mobilePane === 'fx'
                ? 'bg-[#F2B33D] text-[#1A1400] font-semibold'
                : 'text-[#9AA1B2]'
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>FX & Sends</span>
          </button>
        </div>

        <select
          value={selectedTrack.index}
          aria-label="Select Mixer Insert"
          onChange={(e) => setSelectedMixerTrack(Number(e.target.value))}
          className="h-8 max-w-[140px] px-2 bg-[#0F1115] border border-[#2E3342] rounded font-mono text-xs font-semibold text-[#F2B33D] focus:outline-none focus:border-[#F2B33D] truncate"
        >
          {project.mixer.tracks.map((t) => (
            <option key={t.index} value={t.index}>
              {t.index === 0
                ? 'MST · Master'
                : `${String(t.index).padStart(2, '0')} · ${t.name}`}
            </option>
          ))}
        </select>
      </div>

      {/* Console Faders Area (Visible on lg+ OR mobilePane === 'faders') */}
      <div
        className={`${
          mobilePane === 'faders' ? 'flex' : 'hidden lg:flex'
        } flex-1 min-w-0 min-h-0 overflow-hidden`}
      >
        <div className="border-r-2 border-[#F2B33D]/40 shrink-0 h-full">
          {renderStrip(masterTrack)}
        </div>
        <div className="flex-1 flex overflow-x-auto h-full">
          {insertTracks.map((t) => renderStrip(t))}
        </div>
      </div>

      {/* FX Rack & Routing Inspector (Visible on lg+ OR mobilePane === 'fx') */}
      <aside
        className={`${
          mobilePane === 'fx' ? 'flex' : 'hidden lg:flex'
        } w-full lg:w-[348px] bg-[#14171D] lg:border-l border-[#2E3342] flex-col shrink-0 flex-1 lg:flex-none min-h-0 overflow-hidden`}
      >
        <div className="h-11 px-3 border-b border-[#2E3342] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <Sliders className="w-4 h-4 text-[#F2B33D] shrink-0" />
            <span className="font-mono text-xs font-bold text-[#F2B33D] shrink-0">
              {selectedTrack.index === 0
                ? 'MST'
                : `INS ${String(selectedTrack.index).padStart(2, '0')}`}
            </span>
            <input
              type="text"
              value={selectedTrack.name}
              onChange={(e) =>
                updateTrack(selectedTrack.index, (t) => ({ ...t, name: e.target.value }), false)
              }
              className="bg-transparent text-xs font-semibold text-[#E8EAF0] focus:outline-none focus:bg-[#0F1115] px-1.5 py-0.5 rounded min-w-0 flex-1"
            />
          </div>

          <div ref={addFxMenuRef} className="relative shrink-0">
            <button
              onClick={() => setAddFxOpen((o) => !o)}
              className="h-8 md:h-7 px-2.5 rounded bg-[#F2B33D] hover:bg-[#F5C05B] text-[#1A1400] font-semibold text-xs flex items-center gap-1 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add FX</span>
            </button>
            {addFxOpen && (
              <div className="absolute right-0 mt-1 w-52 bg-[#181B22] border border-[#2E3342] rounded-lg shadow-2xl py-1 z-50">
                {ALL_EFFECT_TYPES.map((type) => (
                  <button
                    key={type}
                    onClick={() => addEffect(type)}
                    className="w-full px-3 py-2.5 lg:py-2 text-left text-xs text-[#E8EAF0] hover:bg-[#222632] flex items-center justify-between"
                  >
                    <span>{EFFECT_DEFINITIONS[type].label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          {selectedTrack.effects.length === 0 ? (
            <div className="p-6 rounded-lg bg-[#181B22] border border-dashed border-[#2E3342] text-center space-y-2">
              <Activity className="w-6 h-6 text-[#9AA1B2]/40 mx-auto" />
              <p className="text-xs text-[#9AA1B2]">
                No effects on {selectedTrack.name}. Add EQ, Compressor/Sidechain, Reverb, Delay, or Saturator.
              </p>
              <button
                onClick={() => addEffect('EQ')}
                className="px-3 py-2 rounded bg-[#222632] hover:bg-[#2E3342] text-xs font-medium text-[#F2B33D]"
              >
                + Add 3-Band EQ
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {selectedTrack.effects.map((slot, slotIdx) => {
                const def = EFFECT_DEFINITIONS[slot.type];
                const isExpanded = expandedSlotId === slot.id;
                return (
                  <div
                    key={slot.id}
                    className="rounded-lg bg-[#181B22] border border-[#2E3342] overflow-hidden"
                  >
                    <div
                      onClick={() => setExpandedSlotId(isExpanded ? null : slot.id)}
                      className="px-2.5 py-2 flex items-center justify-between gap-2 cursor-pointer hover:bg-[#1E222D]"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            updateSlot(slot.id, (s) => ({ ...s, enabled: !s.enabled }));
                          }}
                          title="Bypass Effect"
                          className={`w-7 h-7 md:w-6 md:h-6 rounded flex items-center justify-center transition-colors shrink-0 ${
                            slot.enabled
                              ? 'bg-[#F2B33D]/20 text-[#F2B33D]'
                              : 'bg-[#262A36] text-[#9AA1B2]/40'
                          }`}
                        >
                          <Power className="w-3.5 h-3.5" />
                        </button>
                        <span className="text-[10px] font-mono text-[#9AA1B2]">
                          {slotIdx + 1}
                        </span>
                        <span
                          className={`text-xs font-semibold truncate ${
                            slot.enabled ? 'text-[#E8EAF0]' : 'text-[#9AA1B2] line-through'
                          }`}
                        >
                          {def.label}
                        </span>
                      </div>

                      <div
                        className="flex items-center gap-1 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Knob
                          size={24}
                          value={slot.mix}
                          min={0}
                          max={1}
                          defaultValue={def.defaultMix}
                          ariaLabel={`${def.label} Wet/Dry Mix`}
                          ariaValueText={`${Math.round(slot.mix * 100)}%`}
                          title={`Mix: ${Math.round(slot.mix * 100)}%`}
                          onChange={(v) => updateSlot(slot.id, (s) => ({ ...s, mix: v }), false)}
                        />
                        <button
                          onClick={() => moveSlot(slot.id, -1)}
                          className="p-1 text-[#9AA1B2] hover:text-[#E8EAF0]"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => moveSlot(slot.id, 1)}
                          className="p-1 text-[#9AA1B2] hover:text-[#E8EAF0]"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => removeSlot(slot.id)}
                          className="p-1 text-[#9AA1B2] hover:text-[#E5484D]"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="px-3 pb-3 pt-2 border-t border-[#262A36] space-y-2.5 bg-[#14171D]">
                        {slot.type === 'EQ' && (
                          <InteractiveEqCurve
                            params={slot.params}
                            onChangeParams={(next) =>
                              updateSlot(slot.id, (s) => ({ ...s, params: next }), false)
                            }
                          />
                        )}

                        {slot.type === 'COMPRESSOR' && (
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between text-[11px] gap-2">
                              <span className="text-[#9AA1B2]">Sidechain Source</span>
                              <select
                                value={Math.round(slot.params[5] ?? 0)}
                                onChange={(e) => {
                                  const next = [...slot.params];
                                  next[5] = Number(e.target.value);
                                  updateSlot(slot.id, (s) => ({ ...s, params: next }));
                                }}
                                className="h-7 px-1.5 bg-[#0F1115] border border-[#2E3342] rounded font-mono text-[11px] text-[#3DD6C6]"
                              >
                                <option value={0}>None (Internal)</option>
                                {project.mixer.tracks
                                  .filter((t) => t.index > 0 && t.index !== selectedTrack.index)
                                  .map((t) => (
                                    <option key={t.index} value={t.index}>
                                      Ins {String(t.index).padStart(2, '0')} · {t.name}
                                    </option>
                                  ))}
                              </select>
                            </div>
                            {(slot.params[5] ?? 0) > 0 && (
                              <div className="space-y-0.5">
                                <SidechainReductionReadout
                                  active={isPlaying}
                                  trackIndex={selectedMixerTrack}
                                />
                              </div>
                            )}
                          </div>
                        )}

                        {slot.type === 'FILTER' && (
                          <div className="flex items-center gap-1 bg-[#0F1115] p-0.5 rounded border border-[#2E3342]">
                            {['Lowpass', 'Highpass', 'Bandpass'].map((label, mIdx) => (
                              <button
                                key={label}
                                onClick={() => {
                                  const next = [...slot.params];
                                  next[0] = mIdx;
                                  updateSlot(slot.id, (s) => ({ ...s, params: next }));
                                }}
                                className={`flex-1 py-1.5 rounded-sm text-[11px] font-medium ${
                                  Math.round(slot.params[0] ?? 0) === mIdx
                                    ? 'bg-[#F2B33D] text-[#1A1400] font-semibold'
                                    : 'text-[#9AA1B2] hover:text-[#E8EAF0]'
                                }`}
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                        )}

                        <div className="grid grid-cols-1 gap-2">
                          {def.params.map((pDef, pIdx) => {
                            if (slot.type === 'COMPRESSOR' && pIdx === 5) return null;
                            if (slot.type === 'FILTER' && pIdx === 0) return null;
                            const val = slot.params[pIdx] ?? pDef.default;
                            return (
                              <div key={pDef.name} className="space-y-0.5">
                                <div className="flex justify-between text-[11px]">
                                  <span className="text-[#9AA1B2]">{pDef.name}</span>
                                  <span className="font-mono tabular-nums text-[#E8EAF0]">
                                    {pDef.unit === '%'
                                      ? `${Math.round(val * 100)}%`
                                      : `${Number(val.toFixed(1))} ${pDef.unit}`}
                                  </span>
                                </div>
                                <input
                                  type="range"
                                  min={pDef.min}
                                  max={pDef.max}
                                  step={pDef.step ?? 0.01}
                                  value={val}
                                  onChange={(e) => {
                                    const next = [...slot.params];
                                    next[pIdx] = Number(e.target.value);
                                    updateSlot(slot.id, (s) => ({ ...s, params: next }), false);
                                  }}
                                  className="w-full jb-slider"
                                />
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {selectedTrack.index > 0 && (
            <div className="pt-3 border-t border-[#2E3342] space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#E8EAF0] flex items-center gap-1.5">
                  <SendIcon className="w-3.5 h-3.5 text-[#3DD6C6]" />
                  Bus Routing & Sends
                </span>
                <label className="flex items-center gap-1.5 text-[11px] text-[#9AA1B2] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={selectedTrack.toMaster}
                    onChange={(e) =>
                      updateTrack(selectedTrack.index, (t) => ({
                        ...t,
                        toMaster: e.target.checked,
                      }))
                    }
                    className="accent-[#F2B33D]"
                  />
                  <span>To Master</span>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {[7, 8].map((targetIdx) => {
                  if (targetIdx === selectedTrack.index) return null;
                  const target = project.mixer.tracks.find((t) => t.index === targetIdx);
                  const current =
                    selectedTrack.sends.find((s) => s.target === targetIdx)?.level ?? 0;
                  return (
                    <div
                      key={targetIdx}
                      className="p-2 rounded bg-[#181B22] border border-[#262A36] flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="text-[11px] font-medium text-[#E8EAF0] truncate">
                          {target?.name ?? `Ins ${targetIdx}`}
                        </div>
                        <div className="text-[10px] font-mono tabular-nums text-[#9AA1B2]">
                          {Math.round(current * 100)}%
                        </div>
                      </div>
                      <Knob
                        size={28}
                        value={current}
                        min={0}
                        max={1}
                        defaultValue={0}
                        accentColor="#3DD6C6"
                        ariaLabel={`Send ${selectedTrack.name} to ${target?.name ?? `Ins ${targetIdx}`}`}
                        ariaValueText={`${Math.round(current * 100)}%`}
                        title={`Send level: ${Math.round(current * 100)}%`}
                        onChange={(v) => toggleOrSetSend(targetIdx, v)}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
};
