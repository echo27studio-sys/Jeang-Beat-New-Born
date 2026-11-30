import React, { useMemo, useState } from 'react';
import { RotateCcw, RotateCw, Sparkles, Eraser } from 'lucide-react';
import {
  channelColor,
  defaultInstrumentPitch,
  isMelodicInstrument,
  patternLengthTicks,
} from '../model/types';
import {
  applyEuclideanToChannel,
  getActivePattern,
  rotateChannelSteps,
  toggleChannelStep,
  updatePatternNotes,
} from '../model/operations';
import { StudioStore } from '../store/useStudioStore';
import { audioEngine } from '../audio/audioEngine';

interface RingViewProps {
  store: StudioStore;
}

const RING_RADII = [168, 118, 70];

const EUCLID_PRESETS: { label: string; hits: number; rotation: number; desc: string }[] = [
  { label: 'Tresillo E(3,16)', hits: 3, rotation: 0, desc: '3-3-2 Latin / Trap pulse' },
  { label: 'Cinquillo E(5,16)', hits: 5, rotation: 0, desc: 'Bossa / Afro-Cuban 5-hit' },
  { label: 'Four-on-Floor E(4,16)', hits: 4, rotation: 0, desc: 'Steady quarter pulse' },
  { label: 'Khmer 7-Hit E(7,16)', hits: 7, rotation: 2, desc: 'Syncopated 7-beat ring' },
  { label: 'Offbeat Hats E(8,16)', hits: 8, rotation: 1, desc: '8th-note shimmer groove' },
  { label: 'Trap Roll E(11,16)', hits: 11, rotation: 0, desc: 'Dense hi-hat bounce' },
];

export const RingView: React.FC<RingViewProps> = ({ store }) => {
  const { project, commitProject, isPlaying, playheadTick } = store;
  const pattern = getActivePattern(project);

  const drumChannels = useMemo(
    () => project.channels.filter((c) => !isMelodicInstrument(c.instrument)),
    [project.channels]
  );

  const [visibleIds, setVisibleIds] = useState<number[]>(() =>
    drumChannels.slice(0, 3).map((c) => c.id)
  );
  const [activeRingChannelId, setActiveRingChannelId] = useState<number>(
    () => drumChannels[0]?.id ?? project.channels[0]?.id ?? 1
  );
  const [euclidHits, setEuclidHits] = useState(5);
  const [euclidRot, setEuclidRot] = useState(0);

  if (!pattern) return null;

  const steps = pattern.lengthSteps;
  const totalTicks = patternLengthTicks(pattern);
  const playAngle = isPlaying
    ? ((playheadTick % totalTicks) / totalTicks) * Math.PI * 2 - Math.PI / 2
    : -Math.PI / 2;

  const activeVisible = visibleIds
    .map((id) => project.channels.find((c) => c.id === id))
    .filter((c): c is NonNullable<typeof c> => Boolean(c))
    .slice(0, 3);

  const selectedCh =
    project.channels.find((c) => c.id === activeRingChannelId) ?? activeVisible[0];

  const cx = 220;
  const cy = 220;

  const polar = (radius: number, stepIdx: number) => {
    const angle = (stepIdx / steps) * Math.PI * 2 - Math.PI / 2;
    return {
      x: cx + radius * Math.cos(angle),
      y: cy + radius * Math.sin(angle),
    };
  };

  const toggleVisibleChannel = (id: number) => {
    setVisibleIds((prev) => {
      if (prev.includes(id)) {
        if (prev.length === 1) return prev;
        return prev.filter((x) => x !== id);
      }
      if (prev.length >= 3) {
        return [...prev.slice(1), id];
      }
      return [...prev, id];
    });
    setActiveRingChannelId(id);
  };

  const stepActiveFor = (channelId: number, stepIdx: number) => {
    const targetTick = stepIdx * pattern.stepTicks;
    return (pattern.notes[channelId] ?? []).some(
      (n) => Math.abs(n.startTick - targetTick) < pattern.stepTicks / 2
    );
  };

  return (
    <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-y-auto lg:overflow-hidden bg-[#0F1115]">
      {/* Left/Center Circular Rhythm Geometry Canvas */}
      <div className="lg:flex-1 flex flex-col items-center justify-center p-3 sm:p-4 shrink-0 lg:shrink lg:min-h-0">
        <div className="relative w-full max-w-[332px] sm:max-w-[420px] aspect-square">
          <svg viewBox="0 0 440 440" className="w-full h-full select-none touch-manipulation">
            {/* Background radial beat spokes */}
            {Array.from({ length: steps }).map((_, s) => {
              const isBeat = s % (pattern.stepTicks === 32 ? 3 : 4) === 0;
              const inner = polar(48, s);
              const outer = polar(188, s);
              const labelPos = polar(204, s);
              return (
                <g key={`spoke-${s}`}>
                  <line
                    x1={inner.x}
                    y1={inner.y}
                    x2={outer.x}
                    y2={outer.y}
                    stroke={isBeat ? '#353B4C' : '#1E222E'}
                    strokeWidth={isBeat ? 1.3 : 1}
                    strokeDasharray={isBeat ? undefined : '2 4'}
                  />
                  {isBeat && (
                    <text
                      x={labelPos.x}
                      y={labelPos.y}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#9AA1B2"
                      fontSize="11"
                      fontFamily="JetBrains Mono, monospace"
                    >
                      {s + 1}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Concentric Rings + Polygons + Interactive Nodes */}
            {activeVisible.map((ch, ringIdx) => {
              const radius = RING_RADII[ringIdx] ?? 70;
              const col = channelColor(ch.color);
              const isSelectedRing = ch.id === selectedCh?.id;

              const activeIndices: number[] = [];
              for (let s = 0; s < steps; s++) {
                if (stepActiveFor(ch.id, s)) activeIndices.push(s);
              }

              const polygonPoints = activeIndices
                .map((s) => {
                  const pt = polar(radius, s);
                  return `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`;
                })
                .join(' ');

              return (
                <g key={ch.id}>
                  {/* Base circular track */}
                  <circle
                    cx={cx}
                    cy={cy}
                    r={radius}
                    fill="none"
                    stroke={isSelectedRing ? col : '#2E3342'}
                    strokeOpacity={isSelectedRing ? 0.5 : 0.85}
                    strokeWidth={isSelectedRing ? 2 : 1.2}
                  />

                  {/* Geometric Rhythm Polygon */}
                  {activeIndices.length >= 2 && (
                    <polygon
                      points={polygonPoints}
                      fill={col}
                      fillOpacity={isSelectedRing ? 0.14 : 0.06}
                      stroke={col}
                      strokeWidth={isSelectedRing ? 2.4 : 1.5}
                      strokeOpacity={0.88}
                      strokeLinejoin="round"
                    />
                  )}

                  {/* Clickable Step Nodes */}
                  {Array.from({ length: steps }).map((_, s) => {
                    const pt = polar(radius, s);
                    const on = stepActiveFor(ch.id, s);
                    return (
                      <g
                        key={`${ch.id}-${s}`}
                        onClick={() => {
                          setActiveRingChannelId(ch.id);
                          commitProject((p) => toggleChannelStep(p, ch.id, s));
                          if (!on && !isPlaying) {
                            audioEngine.triggerChannelLive(
                              ch,
                              defaultInstrumentPitch(ch.instrument),
                              105
                            );
                          }
                        }}
                        className="cursor-pointer"
                      >
                        {/* Enlarged invisible touch hitbox for effortless mobile tapping */}
                        <circle cx={pt.x} cy={pt.y} r={15} fill="transparent" />
                        <circle
                          cx={pt.x}
                          cy={pt.y}
                          r={on ? (isSelectedRing ? 8.5 : 7) : 5}
                          fill={on ? col : '#181B22'}
                          stroke={on ? '#FFFFFF' : '#353B4C'}
                          strokeWidth={on ? 1.8 : 1.2}
                        />
                      </g>
                    );
                  })}
                </g>
              );
            })}

            {/* Live Rotating Playhead Hand */}
            <g>
              <line
                x1={cx}
                y1={cy}
                x2={cx + 188 * Math.cos(playAngle)}
                y2={cy + 188 * Math.sin(playAngle)}
                stroke={isPlaying ? '#F2B33D' : '#353B4C'}
                strokeWidth={isPlaying ? 2.2 : 1.4}
                strokeLinecap="round"
              />
              <circle
                cx={cx}
                cy={cy}
                r="26"
                fill="#14171D"
                stroke="#2E3342"
                strokeWidth="1.5"
              />
              <text
                x={cx}
                y={cy - 4}
                textAnchor="middle"
                fill="#F2B33D"
                fontSize="12"
                fontWeight="700"
                fontFamily="JetBrains Mono, monospace"
              >
                {project.tempo}
              </text>
              <text
                x={cx}
                y={cy + 10}
                textAnchor="middle"
                fill="#9AA1B2"
                fontSize="8"
                fontFamily="JetBrains Mono, monospace"
              >
                BPM
              </text>
            </g>
          </svg>
        </div>
        <p className="text-[11px] sm:text-xs text-[#9AA1B2] mt-1.5 text-center max-w-sm">
          Tap any node to toggle hits · Up to 3 concentric channels
        </p>
      </div>

      {/* Right Control Rail: Ring Layers, Rotation, Euclidean Generator */}
      <div className="w-full lg:w-80 bg-[#14171D] border-t lg:border-t-0 lg:border-l border-[#2E3342] p-3.5 sm:p-4 lg:overflow-y-auto space-y-5 shrink-0">
        {/* Ring Layers */}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-[#E8EAF0]">Active Rings (Max 3)</h3>
            <span className="text-[11px] font-mono text-[#9AA1B2]">{activeVisible.length}/3</span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {drumChannels.map((ch) => {
              const on = visibleIds.includes(ch.id);
              const isEdit = selectedCh?.id === ch.id;
              const col = channelColor(ch.color);
              return (
                <button
                  key={ch.id}
                  onClick={() => toggleVisibleChannel(ch.id)}
                  className={`h-8 px-2.5 rounded border text-xs font-medium flex items-center justify-between gap-1.5 transition-colors ${
                    isEdit
                      ? 'bg-[#222632] border-[#F2B33D] text-[#E8EAF0]'
                      : on
                        ? 'bg-[#1B1F2A] border-[#3E4559] text-[#E8EAF0]'
                        : 'bg-[#0F1115] border-[#262A36] text-[#9AA1B2] hover:text-[#E8EAF0]'
                  }`}
                >
                  <span className="flex items-center gap-1.5 truncate">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: on ? col : '#353B4C' }}
                    />
                    <span className="truncate">{ch.name}</span>
                  </span>
                  {on && (
                    <span className="text-[10px] font-mono text-[#9AA1B2]">
                      R{activeVisible.findIndex((x) => x.id === ch.id) + 1}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </section>

        {/* Selected Ring Controls */}
        {selectedCh && (
          <section className="space-y-3 pt-3 border-t border-[#2E3342]">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span
                  className="w-2.5 h-2.5 rounded-xs"
                  style={{ backgroundColor: channelColor(selectedCh.color) }}
                />
                <span className="text-xs font-semibold text-[#E8EAF0]">
                  Editing: {selectedCh.name}
                </span>
              </div>
              <button
                onClick={() =>
                  commitProject((p) => updatePatternNotes(p, pattern.id, selectedCh.id, []))
                }
                className="text-[11px] text-[#9AA1B2] hover:text-[#E5484D] flex items-center gap-1"
              >
                <Eraser className="w-3 h-3" />
                Clear
              </button>
            </div>

            {/* Rotate Step Buttons */}
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => commitProject((p) => rotateChannelSteps(p, selectedCh.id, -1))}
                className="h-8 rounded bg-[#181B22] hover:bg-[#222632] border border-[#2E3342] text-xs font-medium text-[#E8EAF0] flex items-center justify-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#F2B33D]" />
                <span>Rotate -1</span>
              </button>
              <button
                onClick={() => commitProject((p) => rotateChannelSteps(p, selectedCh.id, 1))}
                className="h-8 rounded bg-[#181B22] hover:bg-[#222632] border border-[#2E3342] text-xs font-medium text-[#E8EAF0] flex items-center justify-center gap-1.5"
              >
                <RotateCw className="w-3.5 h-3.5 text-[#F2B33D]" />
                <span>Rotate +1</span>
              </button>
            </div>

            {/* Euclidean Generator */}
            <div className="space-y-2.5 p-3 rounded-lg bg-[#181B22] border border-[#2E3342]">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#E8EAF0] flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[#F2B33D]" />
                  Euclidean Generator
                </span>
                <span className="font-mono text-xs text-[#F2B33D] tabular-nums">
                  E({euclidHits}, {steps})
                </span>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-[#9AA1B2]">
                  <span>Hits</span>
                  <span className="font-mono tabular-nums text-[#E8EAF0]">{euclidHits}</span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={steps}
                  value={euclidHits}
                  onChange={(e) => {
                    const h = Number(e.target.value);
                    setEuclidHits(h);
                    commitProject((p) => applyEuclideanToChannel(p, selectedCh.id, h, euclidRot));
                  }}
                  className="w-full jb-slider"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-[#9AA1B2]">
                  <span>Rotation Offset</span>
                  <span className="font-mono tabular-nums text-[#E8EAF0]">{euclidRot}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={steps - 1}
                  value={euclidRot}
                  onChange={(e) => {
                    const r = Number(e.target.value);
                    setEuclidRot(r);
                    commitProject((p) => applyEuclideanToChannel(p, selectedCh.id, euclidHits, r));
                  }}
                  className="w-full jb-slider"
                />
              </div>
            </div>

            {/* Classic World / Trap Euclidean Presets */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-[#9AA1B2]">Quick Groove Shapes</div>
              <div className="space-y-1">
                {EUCLID_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    onClick={() => {
                      const clamped = Math.min(steps, preset.hits);
                      setEuclidHits(clamped);
                      setEuclidRot(preset.rotation);
                      commitProject((p) =>
                        applyEuclideanToChannel(p, selectedCh.id, clamped, preset.rotation)
                      );
                    }}
                    className="w-full min-h-[40px] px-2.5 py-2 rounded bg-[#181B22] hover:bg-[#222632] border border-[#262A36] text-left flex items-center justify-between gap-2 transition-colors"
                  >
                    <span className="text-xs font-medium text-[#E8EAF0] truncate">
                      {preset.label}
                    </span>
                    <span className="text-[10px] text-[#9AA1B2] truncate shrink-0 max-w-[46%] text-right">
                      {preset.desc}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
