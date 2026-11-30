import React from 'react';
import { Layers, Music2, LayoutList, Sliders } from 'lucide-react';
import { StudioView } from '../model/types';
import { StudioStore } from '../store/useStudioStore';

interface MobileBottomNavProps {
  store: StudioStore;
}

const MOBILE_TABS: {
  id: StudioView;
  label: string;
  icon: React.FC<{ className?: string }>;
}[] = [
  { id: 'pattern', label: 'Pattern', icon: Layers },
  { id: 'pianoroll', label: 'Piano', icon: Music2 },
  { id: 'playlist', label: 'Playlist', icon: LayoutList },
  { id: 'mixer', label: 'Mixer', icon: Sliders },
];

export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({ store }) => {
  const { activeView, setActiveView } = store;

  return (
    <nav
      aria-label="Studio Views"
      className="md:hidden h-[54px] pb-safe bg-[#14171D]/95 backdrop-blur-md border-t border-[#2E3342] grid grid-cols-4 shrink-0 z-30"
    >
      {MOBILE_TABS.map((tab) => {
        const Icon = tab.icon;
        const active = activeView === tab.id;
        return (
          <button
            key={tab.id}
            onClick={() => setActiveView(tab.id)}
            className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[44px] transition-colors ${
              active ? 'text-[#F2B33D]' : 'text-[#9AA1B2] active:text-[#E8EAF0]'
            }`}
          >
            {active && (
              <span className="absolute top-0 inset-x-4 h-[2px] rounded-b bg-[#F2B33D]" />
            )}
            <Icon className="w-[18px] h-[18px]" />
            <span className="text-[10px] font-medium tracking-tight leading-none whitespace-nowrap">
              {tab.label}
            </span>
          </button>
        );
      })}
    </nav>
  );
};
