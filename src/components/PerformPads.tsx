import React, { useEffect, useState } from 'react';
import { X, Circle, Music2, Drum } from 'lucide-react';
import {
  SCALES,
  channelColor,
  defaultInstrumentPitch,
  midiToNoteName,
} from '../model/types';
import { getPadGlideOptions, mapPadVelocityFromY } from '../model/padVelocity';
import { StudioStore } from '../store/useStudioStore';

interface PerformPadsProps {
  store: StudioStore;
}

const KEY_HINTS = [
  '1', '2', '3', '4',
  'Q', 'W', 'E', 'R',
  'A', 'S', 'D', 'F',
  'Z', 'X', 'C', 'V',
];

export const PerformPads: React.FC<PerformPadsProps> = ({ store }) => {
  const {
    project,
    selectedChannelId,
    isRecording,
    toggleRecord,
    recordLiveHit,
    setPerformPadsOpen,
  } = store;

  const [padMode, setPadMode] = useState<'drums' | 'scale'>('drums');
  const [octave, setOctave] = useState(3);
  const [activePadIndex, setActivePadIndex] = useState<number | null>(null);
  const [fullVelocity, setFullVelocity] = useState(false);

  const selectedChannel =
    project.channels.find((c) => c.id === selectedChannelId) ?? project.channels[0];

  const scaleIntervals = SCALES[project.scale.scale].intervals;

  const triggerPad = (idx: number, pointerVelocity?: number, useHaptics = false) => {
    setActivePadIndex(idx);
    window.setTimeout(() => {
      setActivePadIndex((curr) => (curr === idx ? null : curr));
    }, 120);
    if (useHaptics && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(8);
    }

    if (padMode === 'drums') {
      const ch = project.channels[idx];
      if (!ch) return;
      const velocity = fullVelocity ? 127 : pointerVelocity ?? 112;
      recordLiveHit(ch, defaultInstrumentPitch(ch.instrument), velocity, {
        ...getPadGlideOptions(ch.instrument.type),
      });
    } else if (selectedChannel) {
      const deg = idx % scaleIntervals.length;
      const octShift = Math.floor(idx / scaleIntervals.length);
      const midi = (octave + 1 + octShift) * 12 + project.scale.root + scaleIntervals[deg];
      recordLiveHit(
        selectedChannel,
        Math.min(96, midi),
        fullVelocity ? 127 : pointerVelocity ?? 106,
        getPadGlideOptions(selectedChannel.instrument.type)
      );
    }
  };

  // QWERTY Live Performance Bindings
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const key = e.key.toUpperCase();
      const padIdx = KEY_HINTS.indexOf(key);
      if (padIdx >= 0) {
        e.preventDefault();
        triggerPad(padIdx);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  return (
    <div className="fixed inset-x-2 bottom-[60px] md:inset-x-auto md:bottom-3 md:right-3 md:w-[432px] max-h-[68dvh] bg-[#14171D] border border-[#2E3342] rounded-xl shadow-2xl z-40 flex flex-col overflow-hidden">
      {/* Header */}
      <div className="h-11 sm:h-10 px-2.5 sm:px-3 bg-[#181B22] border-b border-[#2E3342] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
          <span className="text-xs font-semibold text-[#E8EAF0] whitespace-nowrap">Pads</span>
          <div className="flex items-center bg-[#0F1115] border border-[#2E3342] rounded p-0.5 shrink-0">
            <button
              onClick={() => setPadMode('drums')}
              className={`h-7 sm:h-6 px-2 rounded-sm text-[11px] font-medium flex items-center gap-1 whitespace-nowrap ${
                padMode === 'drums'
                  ? 'bg-[#F2B33D] text-[#1A1400] font-semibold'
                  : 'text-[#9AA1B2] hover:text-[#E8EAF0]'
              }`}
            >
              <Drum className="w-3 h-3" />
              Kit
            </button>
            <button
              onClick={() => setPadMode('scale')}
              className={`h-7 sm:h-6 px-2 rounded-sm text-[11px] font-medium flex items-center gap-1 whitespace-nowrap ${
                padMode === 'scale'
                  ? 'bg-[#3DD6C6] text-[#081A18] font-semibold'
                  : 'text-[#9AA1B2] hover:text-[#E8EAF0]'
              }`}
            >
              <Music2 className="w-3 h-3" />
              Scale
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            aria-pressed={fullVelocity}
            onClick={() => setFullVelocity((value) => !value)}
            title="Force every pad hit to MIDI velocity 127"
            className={`h-7 sm:h-6 px-2 rounded text-[10px] font-semibold whitespace-nowrap border ${
              fullVelocity
                ? 'bg-[#F2B33D]/20 border-[#F2B33D] text-[#F2B33D]'
                : 'bg-[#222632] border-[#2E3342] text-[#9AA1B2]'
            }`}
          >
            Full Vel
          </button>
          {padMode === 'scale' && (
            <div className="flex items-center gap-1 text-[11px] font-mono text-[#9AA1B2]">
              <button
                onClick={() => setOctave((o) => Math.max(1, o - 1))}
                className="w-7 h-7 sm:w-5 sm:h-5 rounded bg-[#222632] text-[#E8EAF0] flex items-center justify-center"
              >
                -
              </button>
              <span className="w-6 text-center text-[#E8EAF0]">C{octave}</span>
              <button
                onClick={() => setOctave((o) => Math.min(6, o + 1))}
                className="w-7 h-7 sm:w-5 sm:h-5 rounded bg-[#222632] text-[#E8EAF0] flex items-center justify-center"
              >
                +
              </button>
            </div>
          )}

          <button
            onClick={toggleRecord}
            className={`h-7 sm:h-6 px-2 rounded text-[11px] font-semibold flex items-center gap-1 transition-colors whitespace-nowrap ${
              isRecording
                ? 'bg-[#E5484D] text-white'
                : 'bg-[#222632] text-[#E5484D] hover:bg-[#2C3242]'
            }`}
          >
            <Circle className="w-2.5 h-2.5 fill-current" />
            <span>{isRecording ? 'Rec' : 'Rec'}</span>
          </button>

          <button
            onClick={() => setPerformPadsOpen(false)}
            aria-label="Close Perform Pads"
            className="w-8 h-8 sm:w-6 sm:h-6 rounded flex items-center justify-center text-[#9AA1B2] hover:text-[#E8EAF0] hover:bg-[#222632]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* 4x4 Tactile MPC Pad Grid (Scrollable on short landscape screens) */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2.5 sm:p-3 grid grid-cols-4 gap-1.5 sm:gap-2">
        {Array.from({ length: 16 }).map((_, idx) => {
          const isHit = activePadIndex === idx;
          let label = '—';
          let sub = '';
          let color = '#2E3342';
          let disabled = false;

          if (padMode === 'drums') {
            const ch = project.channels[idx];
            if (ch) {
              label = ch.name;
              sub = ch.instrument.type === 'bass808' ? '808' : ch.instrument.type === 'synth' ? 'Synth' : 'Drum';
              color = channelColor(ch.color);
            } else {
              disabled = true;
            }
          } else if (selectedChannel) {
            const deg = idx % scaleIntervals.length;
            const octShift = Math.floor(idx / scaleIntervals.length);
            const midi = (octave + 1 + octShift) * 12 + project.scale.root + scaleIntervals[deg];
            label = midiToNoteName(midi);
            sub = selectedChannel.name;
            color = channelColor(selectedChannel.color);
          }

          return (
            <button
              key={idx}
              disabled={disabled}
              onPointerDown={(e) => {
                e.preventDefault();
                const rect = e.currentTarget.getBoundingClientRect();
                const velocity = mapPadVelocityFromY(e.clientY, rect.top, rect.height, fullVelocity);
                triggerPad(idx, velocity, e.pointerType !== 'mouse');
              }}
              style={{
                borderColor: isHit ? '#FFFFFF' : disabled ? '#222632' : `${color}88`,
                backgroundColor: isHit ? color : disabled ? '#101318' : '#1A1E28',
              }}
              className={`h-14 sm:h-16 rounded-md border p-1.5 sm:p-2 flex flex-col justify-between text-left transition-all active:scale-95 touch-manipulation ${
                disabled ? 'opacity-35 cursor-not-allowed' : 'cursor-pointer hover:bg-[#222736]'
              }`}
            >
              <div className="flex items-center justify-between w-full">
                <span
                  className={`text-[10px] font-mono font-bold ${
                    isHit ? 'text-[#14110A]' : 'text-[#9AA1B2]'
                  }`}
                >
                  {KEY_HINTS[idx]}
                </span>
                {!disabled && (
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{ backgroundColor: isHit ? '#14110A' : color }}
                  />
                )}
              </div>
              <div className="min-w-0">
                <div
                  className={`text-[11px] sm:text-xs font-semibold truncate ${
                    isHit ? 'text-[#14110A]' : 'text-[#E8EAF0]'
                  }`}
                >
                  {label}
                </div>
                {sub && (
                  <div
                    className={`text-[9px] truncate ${
                      isHit ? 'text-[#14110A]/75' : 'text-[#9AA1B2]'
                    }`}
                  >
                    {sub}
                  </div>
                )}
              </div>
            </button>
          );
        })}
      </div>

      <div className="px-3 py-1.5 bg-[#0F1115] border-t border-[#262A36] text-[10px] text-[#9AA1B2] flex items-center justify-between gap-2 shrink-0">
        <span className="truncate">
          <span className="hidden sm:inline">Play with touch or keys 1–4 / Q–R / A–F / Z–V</span>
          <span className="sm:hidden">Tap pads to play or record</span>
        </span>
        <span className="font-mono text-[#F2B33D] shrink-0 truncate max-w-[120px]">
          {padMode === 'scale' && selectedChannel ? selectedChannel.name : 'All Channels'}
        </span>
      </div>
    </div>
  );
};
