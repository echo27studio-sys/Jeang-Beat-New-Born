import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, Download, FileAudio, Loader2, AlertTriangle } from 'lucide-react';
import JSZip from 'jszip';
import { StudioStore } from '../store/useStudioStore';
import { audioEngine } from '../audio/audioEngine';
import { saveOrShareFile } from '../model/platformExport';
import {
  AudioFormat,
  createChannelStemProject,
  encodeWavBlobToMp3,
  estimateExportPeakMemoryBytes,
  estimateRenderDurationSec,
  estimateStemPackBytes,
} from '../model/audioExport';
import { useModalFocus } from './ui/useModalFocus';

interface ExportWavModalProps {
  store: StudioStore;
}

const MAX_STEM_BUNDLE_BYTES = 128 * 1024 * 1024;
const MAX_ESTIMATED_EXPORT_MEMORY_BYTES = 256 * 1024 * 1024;

function throwIfExportAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('Audio export cancelled', 'AbortError');
}

export const ExportWavModal: React.FC<ExportWavModalProps> = ({ store }) => {
  const { project, exportModalOpen, setExportModalOpen, showToast } = store;

  const [scope, setScope] = useState<'SONG' | 'PAT' | 'LOOP'>('SONG');
  const [exportMode, setExportMode] = useState<'MIX' | 'STEMS'>('MIX');
  const [format, setFormat] = useState<AudioFormat>('WAV');
  const [bitDepth, setBitDepth] = useState<16 | 24>(24);
  const [normalize, setNormalize] = useState(true);
  const [rendering, setRendering] = useState(false);
  const [progress, setProgress] = useState(0);
  const [progressLabel, setProgressLabel] = useState('Rendering offline audio graph...');
  const [confirmingMissing, setConfirmingMissing] = useState(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [saving, setSaving] = useState(false);

  const modalRef = useRef<HTMLDivElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  useModalFocus(exportModalOpen, modalRef, () => setExportModalOpen(false), rendering);

  useEffect(() => {
    setConfirmingMissing(false);
  }, [scope, exportMode, exportModalOpen]);

  const exportChannels = useMemo(
    () => project.channels.filter((channel) => !channel.muted),
    [project.channels]
  );

  const missingSamples = useMemo(() => {
    if (!exportModalOpen) return [];
    const candidates = exportMode === 'MIX'
      ? audioEngine.getMissingRenderSamples(project, scope)
      : exportChannels.flatMap((channel) =>
          audioEngine.getMissingRenderSamples(createChannelStemProject(project, channel.id), scope)
        );
    const unique = new Map(candidates.map((sample) => [sample.sampleId, sample]));
    return Array.from(unique.values());
  }, [exportChannels, exportMode, exportModalOpen, project, scope]);

  if (!exportModalOpen) return null;

  const hasLoop = project.song.loopStart >= 0 && project.song.loopEnd > project.song.loopStart;
  const estimatedStemBytes = estimateStemPackBytes(
    exportChannels.length,
    estimateRenderDurationSec(project, scope),
    format,
    bitDepth
  );
  const stemPackTooLarge = exportMode === 'STEMS' && estimatedStemBytes > MAX_STEM_BUNDLE_BYTES;
  const estimatedPeakMemoryBytes = estimateExportPeakMemoryBytes(
    exportMode === 'STEMS' ? exportChannels.length : 1,
    estimateRenderDurationSec(project, scope),
    format,
    bitDepth,
    exportMode
  );
  const noExportChannels = exportMode === 'STEMS' && exportChannels.length === 0;
  const estimatedMemoryTooLarge = !noExportChannels && estimatedPeakMemoryBytes > MAX_ESTIMATED_EXPORT_MEMORY_BYTES;
  const exportTooLarge = stemPackTooLarge || estimatedMemoryTooLarge;
  const memoryLimitAdvice = format === 'MP3' ? 'Choose a shorter range.' : 'Choose MP3 or a shorter range.';
  const safeProjectName = project.name.replace(/[^a-z0-9-_]+/gi, '_').toLowerCase() || 'jeang_beat';

  const performRender = async () => {
    if (noExportChannels) {
      showToast('No unmuted Channel Rack channels are available to export', 'info');
      return;
    }
    if (exportTooLarge) {
      showToast(`Estimated export memory is too large for a safe render. ${memoryLimitAdvice}`, 'error');
      return;
    }

    const abortController = new AbortController();
    abortControllerRef.current = abortController;
    setCancelRequested(false);
    setSaving(false);
    setRendering(true);
    setProgress(5);
    try {
      let blob: Blob;
      let fileName: string;
      const renderBitDepth = format === 'WAV' ? bitDepth : 16;

      if (exportMode === 'MIX') {
        setProgressLabel('Rendering full mix · Offline engine may take a moment');
        const wav = await audioEngine.renderToWav(project, {
          scope,
          bitDepth: renderBitDepth,
          normalize,
          onProgress: (pct) => setProgress(pct),
        });
        throwIfExportAborted(abortController.signal);
        if (format === 'MP3') {
          setProgressLabel('Encoding full mix as MP3 · 320 kbps...');
          setProgress(88);
          blob = await encodeWavBlobToMp3(wav, 320, abortController.signal);
        } else {
          blob = wav;
        }
        fileName = `${safeProjectName}_${scope.toLowerCase()}_mix${format === 'MP3' ? '_320kbps.mp3' : `_${bitDepth}bit.wav`}`;
      } else {
        const zip = new JSZip();
        const extension = format === 'MP3' ? 'mp3' : 'wav';
        for (let index = 0; index < exportChannels.length; index++) {
          throwIfExportAborted(abortController.signal);
          const channel = exportChannels[index];
          setProgressLabel(`Rendering stem ${index + 1}/${exportChannels.length}: ${channel.name} · Offline engine may take a moment`);
          const stemProject = createChannelStemProject(project, channel.id);
          const wav = await audioEngine.renderToWav(stemProject, {
            scope,
            bitDepth: renderBitDepth,
            normalize: false,
            onProgress: (pct) =>
              setProgress(Math.min(90, Math.round(((index + pct / 100) / exportChannels.length) * 90))),
          });
          throwIfExportAborted(abortController.signal);
          let audio = wav;
          if (format === 'MP3') {
            setProgressLabel(`Encoding stem ${index + 1}/${exportChannels.length}: ${channel.name} · 320 kbps`);
            audio = await encodeWavBlobToMp3(wav, 320, abortController.signal);
          }
          throwIfExportAborted(abortController.signal);
          const safeChannelName = channel.name.replace(/[^a-z0-9-_]+/gi, '_').toLowerCase() || `channel_${channel.id}`;
          zip.file(`${String(index + 1).padStart(2, '0')}_${safeChannelName}.${extension}`, audio, {
            compression: 'STORE',
          });
          setProgress(Math.round(((index + 1) / exportChannels.length) * 90));
        }
        setProgressLabel('Packaging stems...');
        blob = await zip.generateAsync(
          { type: 'blob', compression: 'STORE' },
          (metadata) => setProgress(90 + Math.round(metadata.percent / 10))
        );
        throwIfExportAborted(abortController.signal);
        fileName = `${safeProjectName}_${scope.toLowerCase()}_stems_${format === 'MP3' ? '320kbps' : `${bitDepth}bit`}.zip`;
      }

      throwIfExportAborted(abortController.signal);
      setSaving(true);
      setProgressLabel('Preparing download or share sheet...');
      const result = await saveOrShareFile(blob, fileName);
      if (!result.cancelled) {
        showToast(
          missingSamples.length > 0
            ? `Exported ${fileName} (${missingSamples.length} missing sample${missingSamples.length > 1 ? 's' : ''} omitted)`
            : `Exported ${fileName}`,
          missingSamples.length > 0 ? 'info' : 'gold'
        );
      }
      setExportModalOpen(false);
    } catch (error) {
      if (abortController.signal.aborted) {
        showToast('Export cancelled before the file was saved.', 'info');
      } else {
        const message = error instanceof Error ? error.message : 'Unknown audio export error';
        showToast(`Failed to render or encode audio: ${message}`, 'error');
      }
    } finally {
      if (abortControllerRef.current === abortController) abortControllerRef.current = null;
      setRendering(false);
      setProgress(0);
      setConfirmingMissing(false);
      setCancelRequested(false);
      setSaving(false);
    }
  };

  const requestCancel = () => {
    setCancelRequested(true);
    abortControllerRef.current?.abort();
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
        aria-labelledby="export-audio-modal-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md max-h-[88dvh] bg-[#181B22] border-t sm:border border-[#2E3342] rounded-t-2xl sm:rounded-xl shadow-2xl flex flex-col overflow-hidden focus:outline-none"
      >
        <div className="px-4 py-3 bg-[#14171D] border-b border-[#2E3342] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <FileAudio className="w-4 h-4 text-[#F2B33D] shrink-0" />
            <h2 id="export-audio-modal-title" className="text-sm font-semibold text-[#E8EAF0] truncate">
              Export Audio
            </h2>
          </div>
          <button
            disabled={rendering}
            onClick={() => setExportModalOpen(false)}
            aria-label="Close Export Audio Modal"
            className="w-8 h-8 rounded flex items-center justify-center text-[#9AA1B2] hover:text-[#E8EAF0] hover:bg-[#222632] shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F2B33D]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4 pb-safe">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[#9AA1B2]">Render Range</label>
            <div className="grid grid-cols-3 gap-1.5">
              {([
                { id: 'SONG', label: 'Full Song' },
                { id: 'PAT', label: 'Pattern' },
                { id: 'LOOP', label: 'Loop', disabled: !hasLoop },
              ] as const).map((option) => (
                <button
                  key={option.id}
                  type="button"
                  disabled={'disabled' in option && option.disabled}
                  aria-pressed={scope === option.id}
                  onClick={() => setScope(option.id)}
                  className={`h-10 sm:h-9 px-2 rounded border text-xs font-medium transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F2B33D] ${
                    scope === option.id
                      ? 'bg-[#F2B33D] border-[#F2B33D] text-[#1A1400] font-semibold'
                      : 'bg-[#0F1115] border-[#2E3342] text-[#E8EAF0] hover:bg-[#222632] disabled:opacity-35'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[#9AA1B2]">Export Type</label>
            <div className="grid grid-cols-2 gap-1.5">
              {([
                { id: 'MIX', label: 'Full Mix' },
                { id: 'STEMS', label: `Channel Stems (${exportChannels.length})` },
              ] as const).map((option) => (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={exportMode === option.id}
                  onClick={() => setExportMode(option.id)}
                  className={`h-10 rounded border text-xs font-medium transition-colors ${
                    exportMode === option.id
                      ? 'bg-[#F2B33D] border-[#F2B33D] text-[#1A1400] font-semibold'
                      : 'bg-[#0F1115] border-[#2E3342] text-[#E8EAF0] hover:bg-[#222632]'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
            {exportMode === 'STEMS' && (
              <p className="text-[10px] leading-relaxed text-[#9AA1B2]">
                Stems render one unmuted Channel Rack channel at a time, then download as a ZIP. Channel gain and its assigned insert fader are set to unity; routing and insert effects remain. Playlist audio clips are excluded.
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[#9AA1B2]">File Format</label>
            <div className="grid grid-cols-2 gap-1.5">
              {([
                { id: 'WAV', label: 'WAV · PCM' },
                { id: 'MP3', label: 'MP3 · 320 kbps' },
              ] as const).map((option) => (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={format === option.id}
                  onClick={() => setFormat(option.id)}
                  className={`h-10 rounded border text-xs font-medium transition-colors ${
                    format === option.id
                      ? 'bg-[#222632] border-[#F2B33D] text-[#F2B33D]'
                      : 'bg-[#0F1115] border-[#2E3342] text-[#9AA1B2] hover:text-[#E8EAF0]'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          {format === 'WAV' && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[#9AA1B2]">PCM Bit Depth (44.1 kHz Stereo)</label>
              <div className="grid grid-cols-2 gap-1.5">
                {([16, 24] as const).map((bits) => (
                  <button
                    key={bits}
                    type="button"
                    aria-pressed={bitDepth === bits}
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
          )}

          <label className={`flex items-center justify-between gap-3 p-3 rounded bg-[#0F1115] border border-[#262A36] ${exportMode === 'STEMS' ? 'opacity-60' : 'cursor-pointer'}`}>
            <div>
              <div className="text-xs font-medium text-[#E8EAF0]">Normalize Peak to -0.3 dB</div>
              <div className="text-[11px] text-[#9AA1B2]">
                {exportMode === 'STEMS' ? 'Off for stem packs to preserve relative channel levels' : 'Maximizes loudness cleanly without clipping'}
              </div>
            </div>
            <input
              type="checkbox"
              checked={normalize}
              onChange={(e) => setNormalize(e.target.checked)}
              disabled={exportMode === 'STEMS'}
              className="accent-[#F2B33D] w-4 h-4 shrink-0"
            />
          </label>

          {exportTooLarge && (
            <div role="alert" className="p-3 rounded bg-[#2A1417] border border-[#E5484D]/70 text-[11px] text-[#FFD3D5]">
              Estimated peak export memory is {Math.ceil(estimatedPeakMemoryBytes / (1024 * 1024))} MiB; the safety limit is 256 MiB.
              {stemPackTooLarge && ` The ZIP estimate is ${Math.ceil(estimatedStemBytes / (1024 * 1024))} MiB and exceeds the 128 MiB archive limit.`}
              {' '}{memoryLimitAdvice}
            </div>
          )}

          {missingSamples.length > 0 && (
            <div role="alert" className="p-3 rounded-lg bg-[#2A1417] border border-[#E5484D]/70 space-y-2">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-[#E5484D] shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="text-xs font-semibold text-[#FFD3D5]">
                    {missingSamples.length} Missing Audio Sample{missingSamples.length > 1 ? 's' : ''} in {scope} Range
                  </div>
                  <p className="text-[11px] text-[#FFD3D5]/80">
                    These files are not loaded and will be silent unless you import their Sound Pack first:
                  </p>
                </div>
              </div>
              <ul className="max-h-28 overflow-y-auto space-y-1 pl-6 list-disc text-[11px] text-[#FFD3D5]">
                {missingSamples.map((sample) => (
                  <li key={sample.sampleId} className="truncate">
                    <span className="font-semibold">{sample.name}</span>{' '}
                    <span className="text-[#FFD3D5]/70">({sample.sources.join(', ')})</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {rendering && (
            <div className="space-y-1" role="status" aria-live="polite">
              <div className="flex justify-between text-xs font-mono text-[#9AA1B2]">
                <span className="truncate pr-3">
                  {cancelRequested ? 'Cancel requested; waiting for the current export step...' : progressLabel}
                </span>
                <span className="text-[#F2B33D] tabular-nums">{progress}%</span>
              </div>
              <div className="h-2 bg-[#0F1115] rounded-full overflow-hidden border border-[#2E3342]">
                <div className="h-full bg-[#F2B33D] transition-all duration-150" style={{ width: `${progress}%` }} />
              </div>
              {cancelRequested && (
                <p className="text-[11px] text-[#9AA1B2]">
                  Offline rendering and ZIP packaging must finish before cancellation takes effect. Canceled audio will not be saved.
                </p>
              )}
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
                disabled={rendering || exportTooLarge || noExportChannels}
                onClick={() => void performRender()}
                className="h-11 sm:h-10 rounded-md bg-[#E5484D] hover:bg-[#F05A5F] disabled:opacity-50 text-white font-semibold text-xs flex items-center justify-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export Anyway</span>
              </button>
            </div>
          ) : (
            <button
              disabled={rendering || exportTooLarge || noExportChannels}
              onClick={handleRenderClick}
              className="w-full h-11 sm:h-10 rounded-md bg-[#F2B33D] hover:bg-[#F5C05B] disabled:opacity-50 text-[#1A1400] font-semibold text-xs flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              {rendering ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Rendering...</span>
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  <span>
                    {missingSamples.length > 0
                      ? 'Review Missing Samples & Export'
                      : exportMode === 'STEMS'
                        ? `Render ${exportChannels.length} Stems & Download ZIP`
                        : `Render & Download ${format}`}
                  </span>
                </>
              )}
            </button>
          )}
          {rendering && !saving && (
            <button
              type="button"
              disabled={cancelRequested}
              onClick={requestCancel}
              className="w-full h-10 rounded-md bg-[#2A1417] border border-[#E5484D]/70 disabled:opacity-60 text-[#FFD3D5] font-semibold text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              {cancelRequested ? 'Cancel requested…' : 'Cancel Export'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
