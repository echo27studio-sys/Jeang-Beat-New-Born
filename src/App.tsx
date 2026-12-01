import { useStudioStore } from './store/useStudioStore';
import { TransportBar } from './components/TransportBar';
import { QuickStartBar } from './components/QuickStartBar';
import { MobileBottomNav } from './components/MobileBottomNav';
import { SoundBrowser } from './components/SoundBrowser';
import { ChannelRack } from './components/ChannelRack';
import { PianoRoll } from './components/PianoRoll';
import { Playlist } from './components/Playlist';
import { Mixer } from './components/Mixer';
import { PerformPads } from './components/PerformPads';
import { ChannelSettingsModal } from './components/ChannelSettingsModal';
import { ExportWavModal } from './components/ExportWavModal';

export default function App() {
  const store = useStudioStore();
  const { activeView, browserOpen, performPadsOpen, toast } = store;

  return (
    <div className="h-[100dvh] w-screen flex flex-col bg-[#0F1115] text-[#E8EAF0] overflow-hidden pt-safe">
      {/* Persistent Adaptive Transport Bar */}
      <TransportBar store={store} />

      {/* Compact Dismissible First-Run Quick-Start Bar */}
      <QuickStartBar store={store} />

      {/* Main Studio Body: Slide-Over/Docked Sound Browser + Active Workspace */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        {browserOpen && <SoundBrowser store={store} />}

        <main className="flex-1 min-w-0 h-full overflow-hidden">
          {activeView === 'pattern' && <ChannelRack store={store} />}
          {activeView === 'pianoroll' && <PianoRoll store={store} />}
          {activeView === 'playlist' && <Playlist store={store} />}
          {activeView === 'mixer' && <Mixer store={store} />}
        </main>

        {/* Floating Perform Pads Overlay */}
        {performPadsOpen && <PerformPads store={store} />}

        {/* Toast Feedback (accessible live region positioned cleanly above mobile tab bar) */}
        <div
          aria-live={toast?.tone === 'error' ? 'assertive' : 'polite'}
          aria-atomic="true"
          className="fixed bottom-16 md:bottom-4 left-1/2 -translate-x-1/2 z-50 pointer-events-none"
        >
          {toast && (
            <div
              role={toast.tone === 'error' ? 'alert' : 'status'}
              className={`max-w-[90vw] px-3.5 py-2 rounded-md border text-xs font-medium shadow-2xl whitespace-nowrap truncate ${
                toast.tone === 'error'
                  ? 'bg-[#2A1417] border-[#E5484D] text-[#FFD3D5]'
                  : toast.tone === 'info'
                    ? 'bg-[#181B22] border-[#3DD6C6] text-[#E8EAF0]'
                    : 'bg-[#181B22] border-[#F2B33D] text-[#F2B33D]'
              }`}
            >
              {toast.text}
            </div>
          )}
        </div>
      </div>

      {/* Thumb-Friendly Mobile Bottom Tab Bar (< md) */}
      <MobileBottomNav store={store} />

      {/* Studio Modals */}
      <ChannelSettingsModal store={store} />
      <ExportWavModal store={store} />
    </div>
  );
}
