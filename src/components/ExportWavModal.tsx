import React, { useState } from 'react';
import { X, Download, FileAudio, Loader2 } from 'lucide-react';
import { StudioStore } from '../store/useStudioStore';
import { audioEngine } from '../audio/audioEngine';
import { saveOrShareFile } from '../model/platformExport';

interface ExportWavModalProps {
  store: StudioStore;
}

export const ExportWavModal: React.FC<ExportWavModalProps> = ({ store }) => {
  const { project, exportModalOpen, setExportModalOpen, showToast } = store;

  const [scope, setScope] = useState<'SONG' | 'PAT' | 'LOOP'>('SONG');
  const [bitDepth, setBitDepth] = useState<16 | 24>(24);
  const [normalize, setNormalize] = useState(true);
  const [rendering, setRendering] = useState(false);
  const [progress, setProgress] = useState(0);

  if (!exportModalOpen) return null;

  const hasLoop =
    project.song.loopStart >= 0 && project.song.loopEnd > project.song.loopStart;

  const handleRender = async () => {
    setRendering(true);
    setProgress(5);
    try {
      const blob = await audioEngine.renderToWav(project, {
        scope,
        bitDepth,
        normalize,
        onProgress: (pct) => setProgress(pct),
      });
      const safeName =
        project.name.replace(/[^a-z0-9-_]+/gi, '_').toLowerCase() || 'jeang_beat';
      const fileName = `${safeName}_${scope.toLowerCase()}_${bitDepth}bit.wav`;
      const result = await saveOrShareFile(blob, fileName);
      if (!result.cancelled) {
        showToast(`Exported ${fileName}`);
      }
      setExportModalOpen(false);
    } catch {
      showToast('Failed to render WAV audio', 'error');
    } finally {
      setRendering(false);
      setProgress(0);
    }
  };

  return (
    <div
      className="fixed inset-0 bg-black/70 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4 z-50"
      onClick={() => !rendering && setExportModalOpen(false)}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md max-h-[88dvh] bg-[#181B22] border-t sm:border border-[#2E3342] rounded-t-2xl sm:rounded-xl shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="px-4 py-3 bg-[#14171D] border-b border-[#2E3342] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <FileAudio className="w-4 h-4 text-[#F2B33D] shrink-0" />
            <span className="text-sm font-semibold text-[#E8EAF0] truncate">
              Export Audio (Studio WAV)
            </span>
          </div>
          <button
            disabled={rendering}
            onClick={() => setExportModalOpen(false)}
            aria-label="Close Export WAV Modal"
            className="w-8 h-8 rounded flex items-center justify-center text-[#9AA1B2] hover:text-[#E8EAF0] hover:bg-[#222632] shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4 pb-safe">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[#9AA1B2]">Render Range</label>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: 'SONG', label: 'Full Song' },
                  { id: 'PAT', label: 'Pattern' },
                  { id: 'LOOP', label: 'Loop', disabled: !hasLoop },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  disabled={'disabled' in opt && opt.disabled}
                  onClick={() => setScope(opt.id)}
                  className={`h-10 sm:h-9 px-2 rounded border text-xs font-medium transition-colors whitespace-nowrap ${
                    scope === opt.id
                      ? 'bg-[#F2B33D] border-[#F2B33D] text-[#1A1400] font-semibold'
                      : 'bg-[#0F1115] border-[#2E3342] text-[#E8EAF0] hover:bg-[#222632] disabled:opacity-35'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[#9AA1B2]">
              PCM Bit Depth (44.1 kHz Stereo)
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              {([16, 24] as const).map((bits) => (
                <button
                  key={bits}
                  onClick={() => setBitDepth(bits)}
                  className={`h-10 sm:h-9 rounded border text-xs font-mono font-semibold transition-colors whitespace-nowrap ${
                    bitDepth === bits
                      ? 'bg-[#222632] border-[#F2B33D] text-[#F2B33D]'
                      : 'bg-[#0F1115] border-[#2E3342] text-[#9AA1B2] hover:text-[#E8EAF0]'
                  }`}
                >
                  {bits}-bit WAV
                </button>
              ))}
            </div>
          </div>

          <label className="flex items-center justify-between gap-3 p-3 rounded bg-[#0F1115] border border-[#262A36] cursor-pointer">
            <div>
              <div className="text-xs font-medium text-[#E8EAF0]">Normalize Peak to -0.3 dB</div>
              <div className="text-[11px] text-[#9AA1B2]">
                Maximizes loudness cleanly without clipping
              </div>
            </div>
            <input
              type="checkbox"
              checked={normalize}
              onChange={(e) => setNormalize(e.target.checked)}
              className="accent-[#F2B33D] w-4 h-4 shrink-0"
            />
          </label>

          {rendering && (
            <div className="space-y-1">
              <div className="flex justify-between text-xs font-mono text-[#9AA1B2]">
                <span>Rendering offline audio graph...</span>
                <span className="text-[#F2B33D] tabular-nums">{progress}%</span>
              </div>
              <div className="h-2 bg-[#0F1115] rounded-full overflow-hidden border border-[#2E3342]">
                <div
                  className="h-full bg-[#F2B33D] transition-all duration-150"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          )}

          <button
            disabled={rendering}
            onClick={() => void handleRender()}
            className="w-full h-11 sm:h-10 rounded-md bg-[#F2B33D] hover:bg-[#F5C05B] disabled:opacity-50 text-[#1A1400] font-semibold text-xs flex items-center justify-center gap-2 transition-colors"
          >
            {rendering ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Rendering WAV...</span>
              </>
            ) : (
              <>
                <Download className="w-4 h-4" />
                <span>Render & Download WAV</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
