import React from 'react';
import { FolderSearch, Grid, Play, Download, X } from 'lucide-react';
import { StudioStore } from '../store/useStudioStore';

interface QuickStartBarProps {
  store: StudioStore;
}

export const QuickStartBar: React.FC<QuickStartBarProps> = ({ store }) => {
  const {
    quickStartOpen,
    dismissQuickStart,
    setBrowserOpen,
    setActiveView,
    isPlaying,
    togglePlay,
    setExportModalOpen,
  } = store;

  if (!quickStartOpen) return null;

  return (
    <section
      aria-label="Quick-start studio workflow"
      className="bg-[#14171D] border-b border-[#2E3342] px-2.5 md:px-3 py-1.5 flex items-center justify-between gap-2 shrink-0 overflow-x-auto no-scrollbar"
    >
      <div className="flex items-center gap-1.5 md:gap-2 shrink-0">
        <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-[#F2B33D] shrink-0">
          Quick Start
        </span>

        <button
          type="button"
          onClick={() => setBrowserOpen(true)}
          className="h-7 px-2 rounded bg-[#181B22] hover:bg-[#222632] border border-[#2E3342] text-[11px] text-[#E8EAF0] flex items-center gap-1.5 whitespace-nowrap transition-colors"
        >
          <span className="text-[10px] font-mono text-[#F2B33D]">1</span>
          <FolderSearch className="w-3 h-3 text-[#3DD6C6]" />
          <span>Browse Sounds</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveView('pattern')}
          className="h-7 px-2 rounded bg-[#181B22] hover:bg-[#222632] border border-[#2E3342] text-[11px] text-[#E8EAF0] flex items-center gap-1.5 whitespace-nowrap transition-colors"
        >
          <span className="text-[10px] font-mono text-[#F2B33D]">2</span>
          <Grid className="w-3 h-3 text-[#F2B33D]" />
          <span>Build Pattern</span>
        </button>

        <button
          type="button"
          onClick={togglePlay}
          className="h-7 px-2 rounded bg-[#181B22] hover:bg-[#222632] border border-[#2E3342] text-[11px] text-[#E8EAF0] flex items-center gap-1.5 whitespace-nowrap transition-colors"
        >
          <span className="text-[10px] font-mono text-[#F2B33D]">3</span>
          <Play className="w-3 h-3 text-[#46D369]" />
          <span>{isPlaying ? 'Pause Playback' : 'Play / Record'}</span>
        </button>

        <button
          type="button"
          onClick={() => setExportModalOpen(true)}
          className="h-7 px-2 rounded bg-[#181B22] hover:bg-[#222632] border border-[#2E3342] text-[11px] text-[#E8EAF0] flex items-center gap-1.5 whitespace-nowrap transition-colors"
        >
          <span className="text-[10px] font-mono text-[#F2B33D]">4</span>
          <Download className="w-3 h-3 text-[#5B8CFF]" />
          <span>Export WAV</span>
        </button>
      </div>

      <button
        type="button"
        onClick={dismissQuickStart}
        title="Dismiss Quick-Start bar (reopen via ? Help button)"
        aria-label="Dismiss Quick-Start bar"
        className="h-7 w-7 rounded bg-[#181B22] hover:bg-[#222632] border border-[#2E3342] text-[#9AA1B2] hover:text-[#E8EAF0] flex items-center justify-center shrink-0 transition-colors"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </section>
  );
};
