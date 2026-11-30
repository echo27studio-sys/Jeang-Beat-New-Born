import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, Download, FileAudio, Loader2, AlertTriangle } from 'lucide-react';
import { StudioStore } from '../store/useStudioStore';
import { audioEngine } from '../audio/audioEngine';
import { saveOrShareFile } from '../model/platformExport';
import { useModalFocus } from './ui/useModalFocus';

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
  const [confirmingMissing, setConfirmingMissing] = useState(false);

  const modalRef = useRef<HTMLDivElement | null>(null);
  useModalFocus(exportModalOpen, modalRef, () => setExportModalOpen(false), rendering);

  useEffect(() => {
    setConfirmingMissing(false);
  }, [scope, exportModalOpen]);

  const missingSamples = useMemo(() => {
    if (!exportModalOpen) return [];
    return audioEngine.getMissingRenderSamples(project, scope);
  }, [exportModalOpen, project, scope]);

  if (!exportModalOpen) return null;

  const hasLoop =
    project.song.loopStart >= 0 && project.song.loopEnd > project.song.loopStart;

  const performRender = async () => {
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
        showToast(
          missingSamples.length > 0
            ? `Exported ${fileName} (${missingSamples.length} missing sample${
                missingSamples.length > 1 ? 's' : ''
              } omitted)`
            : `Exported ${fileName}`,
          missingSamples.length > 0 ? 'info' : 'gold'
        );
      }
      setExportModalOpen(false);
    } catch {
      showToast('Failed to render WAV audio', 'error');
    } finally {
      setRendering(false);
      setProgress(0);
      setConfirmingMissing(false);
    }
  };

  const handleRenderClick = () => {
    if (missingSamples.length > 0 && !confirmingMissing) {
      setConfirmingMissing(true);
      return;
    }
    void performRender();
  };

  return (
    <div
      className="fixed inset-0 bg-black/70 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4 z-50"
      onClick={() => !rendering && setExportModalOpen(false)}
    >
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-wav-modal-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md max-h-[88dvh] bg-[#181B22] border-t sm:border border-[#2E3342] rounded-t-2xl sm:rounded-xl shadow-2xl flex flex-col overflow-hidden focus:outline-none"
      >
        <div className="px-4 py-3 bg-[#14171D] border-b border-[#2E3342] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <FileAudio className="w-4 h-4 text-[#F2B33D] shrink-0" />
            <h2
              id="export-wav-modal-title"
              className="text-sm font-semibold text-[#E8EAF0] truncate"
            >
              Export Audio (Studio WAV)
            </h2>
          </div>
          <button
            disabled={rendering}
            onClick={() => setExportModalOpen(false)}
            aria-label="Close Export WAV Modal"
            className="w-8 h-8 rounded flex items-center justify-center text-[#9AA1B2] hover:text-[#E8EAF0] hover:bg-[#222632] shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F2B33D]"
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
                  className={`h-10 sm:h-9 px-2 rounded border text-xs font-medium transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F2B33D] ${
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
                  className={`h-10 sm:h-9 rounded border text-xs font-mono font-semibold transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F2B33D] ${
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

          {/* Pre-export Missing Sample Detection Warning */}
          {missingSamples.length > 0 && (
            <div
              role="alert"
              className="p-3 rounded-lg bg-[#2A1417] border border-[#E5484D]/70 space-y-2"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-[#E5484D] shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="text-xs font-semibold text-[#FFD3D5]">
                    {missingSamples.length} Missing Audio Sample
                    {missingSamples.length > 1 ? 's' : ''} in {scope} Range
                  </div>
                  <p className="text-[11px] text-[#FFD3D5]/80">
                    These files are not loaded and will be silent unless you import their Sound Pack first:
                  </p>
                </div>
              </div>
              <ul className="max-h-28 overflow-y-auto space-y-1 pl-6 list-disc text-[11px] text-[#FFD3D5]">
                {missingSamples.map((m) => (
                  <li key={m.sampleId} className="truncate">
                    <span className="font-semibold">{m.name}</span>{' '}
                    <span className="text-[#FFD3D5]/70">({m.sources.join(', ')})</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {rendering && (
            <div className="space-y-1" role="status" aria-live="polite">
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

          {confirmingMissing && missingSamples.length > 0 ? (
            <div className="grid grid-cols-2 gap-2">
              <button
                disabled={rendering}
                onClick={() => setConfirmingMissing(false)}
                className="h-11 sm:h-10 rounded-md bg-[#14171D] hover:bg-[#222632] border border-[#2E3342] text-xs font-medium text-[#E8EAF0] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F2B33D]"
              >
                Cancel
              </button>
              <button
                disabled={rendering}
                onClick={() => void performRender()}
                className="h-11 sm:h-10 rounded-md bg-[#E5484D] hover:bg-[#F05A5F] text-white font-semibold text-xs flex items-center justify-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export Anyway</span>
              </button>
            </div>
          ) : (
            <button
              disabled={rendering}
              onClick={handleRenderClick}
              className="w-full h-11 sm:h-10 rounded-md bg-[#F2B33D] hover:bg-[#F5C05B] disabled:opacity-50 text-[#1A1400] font-semibold text-xs flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              {rendering ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Rendering WAV...</span>
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  <span>
                    {missingSamples.length > 0
                      ? 'Review Missing Samples & Export'
                      : 'Render & Download WAV'}
                  </span>
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
