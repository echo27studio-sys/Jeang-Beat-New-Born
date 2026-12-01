import React, { useRef } from 'react';
import { X, Volume2, Music2, Trash2, Eraser, Sparkles } from 'lucide-react';
import {
  DRUM_SOUNDS,
  DrumSound,
  Instrument,
  JB_COLORS,
  SWING_PRESETS,
  Waveform,
  channelColor,
  defaultInstrumentPitch,
  midiToNoteName,
} from '../model/types';
import {
  fillChannelEveryNSteps,
  getActivePattern,
  humanizeChannelNotes,
  updatePatternNotes,
} from '../model/operations';
import { StudioStore } from '../store/useStudioStore';
import { audioEngine } from '../audio/audioEngine';
import { useModalFocus } from './ui/useModalFocus';

interface ChannelSettingsModalProps {
  store: StudioStore;
}

export const ChannelSettingsModal: React.FC<ChannelSettingsModalProps> = ({ store }) => {
  const {
    project,
    commitProject,
    editingChannelId,
    setEditingChannelId,
    setSelectedChannelId,
    setSelectedMixerTrack,
    setActiveView,
    deleteChannel,
    showToast,
  } = store;

  const modalRef = useRef<HTMLDivElement | null>(null);
  const channel =
    editingChannelId !== null
      ? project.channels.find((c) => c.id === editingChannelId) ?? null
      : null;

  useModalFocus(Boolean(channel), modalRef, () => setEditingChannelId(null));

  if (!channel) return null;

  const pattern = getActivePattern(project);
  const col = channelColor(channel.color);

  const updateChannel = (patch: Partial<typeof channel>, record = false) => {
    commitProject(
      (prev) => ({
        ...prev,
        channels: prev.channels.map((c) => (c.id === channel.id ? { ...c, ...patch } : c)),
      }),
      record
    );
  };

  const updateInstrument = (nextInst: Instrument) => {
    updateChannel({ instrument: nextInst }, false);
  };

  const audition = () => {
    audioEngine.triggerChannelLive(channel, defaultInstrumentPitch(channel.instrument), 110);
  };

  const handleDelete = () => {
    const hadMultiple = project.channels.length > 1;
    deleteChannel(channel.id);
    if (hadMultiple) {
      setEditingChannelId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 bg-black/70 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4 z-50"
      onClick={() => setEditingChannelId(null)}
    >
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="channel-settings-modal-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md max-h-[88dvh] bg-[#181B22] border-t sm:border border-[#2E3342] rounded-t-2xl sm:rounded-xl shadow-2xl flex flex-col overflow-hidden focus:outline-none"
      >
        {/* Header */}
        <div className="px-4 py-3 bg-[#14171D] border-b border-[#2E3342] flex items-center justify-between gap-2 shrink-0">
          <h2 id="channel-settings-modal-title" className="sr-only">
            Channel Settings for {channel.name}
          </h2>
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="w-2.5 h-6 rounded-xs shrink-0" style={{ backgroundColor: col }} />
            <input
              type="text"
              aria-label="Channel name"
              value={channel.name}
              onChange={(e) => updateChannel({ name: e.target.value }, false)}
              className="bg-[#0F1115] border border-[#2E3342] rounded px-2 py-1.5 text-sm font-semibold text-[#E8EAF0] focus:outline-none focus:border-[#F2B33D] flex-1 min-w-0"
            />
          </div>
          <button
            onClick={audition}
            className="h-8 px-3 rounded bg-[#F2B33D] hover:bg-[#F5C05B] text-[#1A1400] text-xs font-semibold flex items-center gap-1 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            <Volume2 className="w-3.5 h-3.5" />
            Test
          </button>
          <button
            onClick={() => setEditingChannelId(null)}
            aria-label="Close channel settings"
            className="w-8 h-8 rounded flex items-center justify-center text-[#9AA1B2] hover:text-[#E8EAF0] hover:bg-[#222632] shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F2B33D]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4 pb-safe">
          {/* Channel Mix Strip (Volume, Pan, Solo/Mute, Mixer Insert, Color) */}
          <div className="p-3 rounded-lg bg-[#14171D] border border-[#262A36] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => updateChannel({ muted: !channel.muted }, true)}
                  className={`h-8 px-3 rounded text-xs font-mono font-bold ${
                    channel.muted
                      ? 'bg-[#262A36] text-[#9AA1B2]'
                      : 'bg-[#4CD964]/20 text-[#4CD964] border border-[#4CD964]/40'
                  }`}
                >
                  {channel.muted ? 'Muted' : 'Active'}
                </button>
                <button
                  onClick={() => updateChannel({ solo: !channel.solo }, true)}
                  className={`h-8 px-3 rounded text-xs font-mono font-bold ${
                    channel.solo
                      ? 'bg-[#F2B33D] text-[#1A1400]'
                      : 'bg-[#222632] text-[#9AA1B2]'
                  }`}
                >
                  Solo
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-[#9AA1B2]">Mixer</span>
                <select
                  value={channel.mixerTrack}
                  onChange={(e) => {
                    const ins = Number(e.target.value);
                    updateChannel({ mixerTrack: ins }, true);
                    setSelectedMixerTrack(ins);
                  }}
                  className="h-8 px-2 bg-[#0F1115] border border-[#2E3342] rounded font-mono text-xs font-semibold text-[#F2B33D]"
                >
                  <option value={0}>Master</option>
                  {Array.from({ length: 24 }, (_, i) => i + 1).map((idx) => (
                    <option key={idx} value={idx}>
                      Ins {String(idx).padStart(2, '0')}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <SliderRow
                label="Volume"
                value={channel.volume}
                min={0}
                max={1}
                step={0.01}
                display={`${Math.round(channel.volume * 100)}%`}
                onChange={(v) => updateChannel({ volume: v }, false)}
              />
              <SliderRow
                label="Pan"
                value={channel.pan}
                min={-1}
                max={1}
                step={0.02}
                display={
                  Math.abs(channel.pan) < 0.03
                    ? 'Center'
                    : channel.pan < 0
                      ? `L ${Math.round(-channel.pan * 100)}`
                      : `R ${Math.round(channel.pan * 100)}`
                }
                onChange={(v) => updateChannel({ pan: v }, false)}
              />
            </div>

            {/* Color Swatches */}
            <div className="flex items-center justify-between gap-1 pt-1">
              {JB_COLORS.channels.map((cHex, cIdx) => (
                <button
                  key={cHex}
                  onClick={() => updateChannel({ color: cIdx }, true)}
                  aria-label={`Color ${cIdx + 1}`}
                  className={`h-6 flex-1 rounded-xs transition-transform ${
                    channel.color === cIdx ? 'ring-2 ring-white scale-105' : 'opacity-80'
                  }`}
                  style={{ backgroundColor: cHex }}
                />
              ))}
            </div>
          </div>

          {/* Channel swing override; undefined inherits the project groove. */}
          <div className="p-3 rounded-lg bg-[#14171D] border border-[#262A36] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-[#E8EAF0]">Groove</h3>
                <p className="text-[10px] text-[#9AA1B2]">
                  {channel.swing === undefined
                    ? `Using project swing · ${Math.round(project.swing * 100)}%`
                    : 'Channel override'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => updateChannel({ swing: undefined }, true)}
                disabled={channel.swing === undefined}
                className="h-8 px-2 rounded bg-[#222632] border border-[#2E3342] text-[10px] font-medium text-[#E8EAF0] disabled:opacity-40"
              >
                Use project
              </button>
            </div>
            <div className="flex items-center gap-1">
              {SWING_PRESETS.map((value) => {
                const label = value === 0 ? 'Off' : `${Math.round(value * 100)}%`;
                return (
                <button
                  key={value}
                  type="button"
                  aria-label={`Set channel swing to ${value === 0 ? 'off' : label}`}
                  onClick={() => updateChannel({ swing: value }, true)}
                  className={`h-7 px-2 rounded border text-[10px] font-mono ${
                    channel.swing === value
                      ? 'bg-[#F2B33D] border-[#F2B33D] text-[#1A1400] font-bold'
                      : 'bg-[#0F1115] border-[#2E3342] text-[#9AA1B2] hover:text-[#E8EAF0]'
                  }`}
                >
                  {label}
                </button>
                );
              })}
            </div>
            <SliderRow
              label="Channel swing"
              value={channel.swing ?? project.swing}
              min={0}
              max={0.75}
              step={0.01}
              display={`${Math.round((channel.swing ?? project.swing) * 100)}%`}
              onChange={(v) => updateChannel({ swing: v }, false)}
            />
            <p className="text-[10px] leading-relaxed text-[#737B8D]">
              Applies to off-beat steps on this pattern’s subdivision grid.
            </p>
          </div>

          {/* Instrument Engine Controls */}
          <div className="space-y-3">
            {(() => {
              const inst = channel.instrument;
              if (inst.type === 'drum') {
                return (
                  <>
                    <div className="space-y-1">
                      <label className="text-xs text-[#9AA1B2]">Drum Synthesizer Voice</label>
                      <select
                        value={inst.sound}
                        onChange={(e) =>
                          updateInstrument({
                            ...inst,
                            sound: e.target.value as DrumSound,
                          })
                        }
                        className="w-full h-9 px-2.5 bg-[#0F1115] border border-[#2E3342] rounded text-xs text-[#E8EAF0]"
                      >
                        {DRUM_SOUNDS.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <SliderRow
                      label="Tune"
                      value={inst.tune}
                      min={-24}
                      max={24}
                      step={0.5}
                      display={`${inst.tune > 0 ? '+' : ''}${inst.tune} st`}
                      onChange={(v) => updateInstrument({ ...inst, tune: v })}
                    />
                    <SliderRow
                      label="Decay"
                      value={inst.decay}
                      min={0.1}
                      max={1.3}
                      step={0.02}
                      display={`${Math.round(inst.decay * 100)}%`}
                      onChange={(v) => updateInstrument({ ...inst, decay: v })}
                    />
                    <SliderRow
                      label="Choke Group (0 = Off)"
                      value={inst.chokeGroup}
                      min={0}
                      max={4}
                      step={1}
                      display={inst.chokeGroup === 0 ? 'Off' : `Group ${inst.chokeGroup}`}
                      onChange={(v) => updateInstrument({ ...inst, chokeGroup: v })}
                    />
                  </>
                );
              }

              if (inst.type === 'bass808') {
                return (
                  <>
                    <SliderRow
                      label="Sub Decay"
                      value={inst.decay}
                      min={0.15}
                      max={3.5}
                      step={0.05}
                      display={`${inst.decay.toFixed(2)} s`}
                      onChange={(v) => updateInstrument({ ...inst, decay: v })}
                    />
                    <SliderRow
                      label="Slide Glide Time"
                      value={inst.glide}
                      min={0}
                      max={0.4}
                      step={0.01}
                      display={`${Math.round(inst.glide * 1000)} ms`}
                      onChange={(v) => updateInstrument({ ...inst, glide: v })}
                    />
                    <SliderRow
                      label="Saturation Drive"
                      value={inst.drive}
                      min={0}
                      max={1}
                      step={0.02}
                      display={`${Math.round(inst.drive * 100)}%`}
                      onChange={(v) => updateInstrument({ ...inst, drive: v })}
                    />
                    <SliderRow
                      label="Pitch Knock Punch"
                      value={inst.punch}
                      min={0}
                      max={1}
                      step={0.02}
                      display={`${Math.round(inst.punch * 100)}%`}
                      onChange={(v) => updateInstrument({ ...inst, punch: v })}
                    />
                    <SliderRow
                      label="Tune"
                      value={inst.tune}
                      min={-12}
                      max={12}
                      step={1}
                      display={`${inst.tune > 0 ? '+' : ''}${inst.tune} st`}
                      onChange={(v) => updateInstrument({ ...inst, tune: v })}
                    />
                  </>
                );
              }

              if (inst.type === 'synth') {
                return (
                  <>
                    <div className="flex items-center gap-1 bg-[#0F1115] p-1 rounded border border-[#2E3342]">
                      {(['SAW', 'SQUARE', 'TRIANGLE', 'SINE'] as Waveform[]).map((wf) => (
                        <button
                          key={wf}
                          onClick={() => updateInstrument({ ...inst, waveform: wf })}
                          className={`flex-1 py-1.5 rounded text-xs font-mono font-semibold ${
                            inst.waveform === wf
                              ? 'bg-[#F2B33D] text-[#1A1400]'
                              : 'text-[#9AA1B2] hover:text-[#E8EAF0]'
                          }`}
                        >
                          {wf}
                        </button>
                      ))}
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <SliderRow
                        label="Cutoff"
                        value={inst.cutoff}
                        min={0.05}
                        max={1}
                        step={0.02}
                        display={`${Math.round(inst.cutoff * 100)}%`}
                        onChange={(v) => updateInstrument({ ...inst, cutoff: v })}
                      />
                      <SliderRow
                        label="Resonance"
                        value={inst.resonance}
                        min={0}
                        max={0.95}
                        step={0.02}
                        display={`${Math.round(inst.resonance * 100)}%`}
                        onChange={(v) => updateInstrument({ ...inst, resonance: v })}
                      />
                      <SliderRow
                        label="Filter Env"
                        value={inst.envAmount}
                        min={0}
                        max={1}
                        step={0.02}
                        display={`${Math.round(inst.envAmount * 100)}%`}
                        onChange={(v) => updateInstrument({ ...inst, envAmount: v })}
                      />
                      <SliderRow
                        label="Osc Detune"
                        value={inst.detune}
                        min={0}
                        max={40}
                        step={1}
                        display={`${inst.detune} ct`}
                        onChange={(v) => updateInstrument({ ...inst, detune: v })}
                      />
                      <SliderRow
                        label="Attack"
                        value={inst.attack}
                        min={0.004}
                        max={0.8}
                        step={0.005}
                        display={`${Math.round(inst.attack * 1000)} ms`}
                        onChange={(v) => updateInstrument({ ...inst, attack: v })}
                      />
                      <SliderRow
                        label="Decay"
                        value={inst.decay}
                        min={0.05}
                        max={1.5}
                        step={0.02}
                        display={`${inst.decay.toFixed(2)} s`}
                        onChange={(v) => updateInstrument({ ...inst, decay: v })}
                      />
                      <SliderRow
                        label="Sustain"
                        value={inst.sustain}
                        min={0}
                        max={1}
                        step={0.02}
                        display={`${Math.round(inst.sustain * 100)}%`}
                        onChange={(v) => updateInstrument({ ...inst, sustain: v })}
                      />
                      <SliderRow
                        label="Release"
                        value={inst.release}
                        min={0.03}
                        max={1.8}
                        step={0.02}
                        display={`${inst.release.toFixed(2)} s`}
                        onChange={(v) => updateInstrument({ ...inst, release: v })}
                      />
                    </div>
                  </>
                );
              }

              return (
                <>
                  <SliderRow
                    label="Root Note"
                    value={inst.rootPitch}
                    min={36}
                    max={84}
                    step={1}
                    display={midiToNoteName(inst.rootPitch)}
                    onChange={(v) => updateInstrument({ ...inst, rootPitch: v })}
                  />
                  <SliderRow
                    label="Fine Tune"
                    value={inst.tune}
                    min={-24}
                    max={24}
                    step={0.5}
                    display={`${inst.tune > 0 ? '+' : ''}${inst.tune} st`}
                    onChange={(v) => updateInstrument({ ...inst, tune: v })}
                  />
                  <SliderRow
                    label="Length / Decay"
                    value={inst.decay}
                    min={0.08}
                    max={1}
                    step={0.02}
                    display={`${Math.round(inst.decay * 100)}%`}
                    onChange={(v) => updateInstrument({ ...inst, decay: v })}
                  />
                </>
              );
            })()}
          </div>

          {/* Quick Pattern & Channel Actions (super handy on phones!) */}
          <div className="pt-3 border-t border-[#2E3342] grid grid-cols-2 gap-2">
            <button
              onClick={() => {
                setSelectedChannelId(channel.id);
                setEditingChannelId(null);
                setActiveView('pianoroll');
              }}
              className="h-9 rounded-md bg-[#222632] hover:bg-[#2C3242] text-xs font-medium text-[#3DD6C6] flex items-center justify-center gap-1.5"
            >
              <Music2 className="w-3.5 h-3.5" />
              <span>Piano Roll</span>
            </button>
            <button
              onClick={() => {
                commitProject((p) => fillChannelEveryNSteps(p, channel.id, 2));
                showToast('Filled every 2 steps');
              }}
              className="h-9 rounded-md bg-[#222632] hover:bg-[#2C3242] text-xs font-medium text-[#E8EAF0]"
            >
              Fill 2 Steps
            </button>
            <button
              onClick={() => {
                commitProject((p) => humanizeChannelNotes(p, channel.id, 0.32));
                showToast(`Humanized "${channel.name}" velocity groove`);
              }}
              className="h-9 rounded-md bg-[#222632] hover:bg-[#2C3242] text-xs font-medium text-[#F2B33D] flex items-center justify-center gap-1.5"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Humanize</span>
            </button>
            <button
              onClick={() => {
                if (pattern) {
                  commitProject((p) => updatePatternNotes(p, pattern.id, channel.id, []));
                  showToast('Cleared channel steps');
                }
              }}
              className="h-9 rounded-md bg-[#222632] hover:bg-[#2C3242] text-xs font-medium text-[#9AA1B2] hover:text-[#E8EAF0] flex items-center justify-center gap-1.5"
            >
              <Eraser className="w-3.5 h-3.5" />
              <span>Clear Steps</span>
            </button>
            <button
              onClick={handleDelete}
              className="col-span-2 h-9 rounded-md bg-[#2A1417] hover:bg-[#3A191D] text-xs font-medium text-[#E5484D] flex items-center justify-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete Channel</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

const SliderRow: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (v: number) => void;
}> = ({ label, value, min, max, step, display, onChange }) => (
  <div className="space-y-1">
    <div className="flex justify-between text-xs">
      <span className="text-[#9AA1B2]">{label}</span>
      <span className="font-mono tabular-nums text-[#E8EAF0]">{display}</span>
    </div>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      aria-label={label}
      onChange={(e) => onChange(Number(e.target.value))}
      className="w-full jb-slider"
    />
  </div>
);
