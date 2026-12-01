import React, { useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  Search,
  Star,
  Upload,
  Plus,
  GripVertical,
  Volume2,
  Folder,
  FolderOpen,
  FolderPlus,
  ChevronRight,
  ChevronDown,
  Trash2,
  Music,
  X,
} from 'lucide-react';
import {
  BUILTIN_BROWSER_SOUNDS,
  BrowserSoundItem,
} from '../model/defaults';
import { ROOT_PITCH, SampleAsset, channelColor } from '../model/types';
import { extractDroppedAudioItems } from '../model/audioDropUtils';
import {
  BrowserDragPayload,
  StudioStore,
} from '../store/useStudioStore';
import { audioEngine } from '../audio/audioEngine';
import { JeangBeatFolderImport } from '@jeangbeat/capacitor-folder-import';

interface SoundBrowserProps {
  store: StudioStore;
}

type CategoryFilter = 'All' | 'Drums' | '808 & Synth' | 'Khmer' | 'Uploaded' | 'Favorites';

const CATEGORIES: CategoryFilter[] = [
  'All',
  'Drums',
  '808 & Synth',
  'Khmer',
  'Uploaded',
  'Favorites',
];

interface FolderTreeNode {
  name: string;
  fullPath: string;
  children: FolderTreeNode[];
  items: BrowserSoundItem[];
  totalCount: number;
}

function collectFolderSampleIds(node: FolderTreeNode): string[] {
  const ids: string[] = [];
  for (const item of node.items) {
    if (item.sampleId) ids.push(item.sampleId);
  }
  for (const child of node.children) {
    ids.push(...collectFolderSampleIds(child));
  }
  return ids;
}

function sampleToBrowserItem(s: SampleAsset, idx: number): BrowserSoundItem {
  return {
    id: `sample_${s.id}`,
    name: s.name,
    pack: s.folderPath || s.packName || 'Single Uploads',
    category: 'Uploaded',
    subtitle: `${s.durationSec.toFixed(1)}s${s.bpm ? ` · ${s.bpm} BPM` : ''}${s.key ? ` · ${s.key}` : ''}`,
    color: (idx + 3) % 8,
    sampleId: s.id,
    instrument: {
      type: 'sampler',
      sampleId: s.id,
      rootPitch: ROOT_PITCH,
      tune: 0,
      decay: 1,
    },
    peaks: s.peaks,
  };
}

function buildSampleFolderTree(
  samples: SampleAsset[],
  query: string,
  favoritesOnly: boolean,
  favorites: string[]
): FolderTreeNode[] {
  const q = query.trim().toLowerCase();
  const rootMap = new Map<string, FolderTreeNode>();
  const singleItems: BrowserSoundItem[] = [];

  const getOrCreateChild = (
    map: Map<string, FolderTreeNode>,
    name: string,
    fullPath: string
  ): FolderTreeNode => {
    let existing = map.get(fullPath);
    if (!existing) {
      existing = { name, fullPath, children: [], items: [], totalCount: 0 };
      map.set(fullPath, existing);
    }
    return existing;
  };

  samples.forEach((sample, idx) => {
    const item = sampleToBrowserItem(sample, idx);
    if (favoritesOnly && !favorites.includes(item.id)) return;
    if (
      q &&
      !item.name.toLowerCase().includes(q) &&
      !item.pack.toLowerCase().includes(q) &&
      !item.subtitle.toLowerCase().includes(q)
    ) {
      return;
    }

    const folderPath = sample.folderPath?.trim();
    if (!folderPath) {
      singleItems.push(item);
      return;
    }

    const segments = folderPath.split('/').filter(Boolean);
    if (segments.length === 0) {
      singleItems.push(item);
      return;
    }

    let current = getOrCreateChild(rootMap, segments[0], segments[0]);
    for (let i = 1; i < segments.length; i++) {
      const nextPath = segments.slice(0, i + 1).join('/');
      let child = current.children.find((c) => c.fullPath === nextPath);
      if (!child) {
        child = {
          name: segments[i],
          fullPath: nextPath,
          children: [],
          items: [],
          totalCount: 0,
        };
        current.children.push(child);
      }
      current = child;
    }
    current.items.push(item);
  });

  const finalizeNode = (node: FolderTreeNode): number => {
    node.children.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    node.items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    let count = node.items.length;
    for (const child of node.children) {
      count += finalizeNode(child);
    }
    node.totalCount = count;
    return count;
  };

  const roots = Array.from(rootMap.values());
  roots.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  roots.forEach(finalizeNode);

  if (singleItems.length > 0) {
    singleItems.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    roots.push({
      name: 'Single Uploads',
      fullPath: '__SINGLE__',
      children: [],
      items: singleItems,
      totalCount: singleItems.length,
    });
  }

  return roots;
}

export const SoundBrowser: React.FC<SoundBrowserProps> = ({ store }) => {
  const {
    project,
    activeView,
    favorites,
    toggleFavorite,
    importProgress,
    importAudioFiles,
    removeSoundPack,
    removeSample,
    handleDropSoundOnChannelRack,
    handleDropSoundOnPlaylist,
    dropFolderSamplesOnPlaylist,
    setBrowserOpen,
    showToast,
  } = store;

  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<CategoryFilter>('All');
  const [selectedId, setSelectedId] = useState<string>(BUILTIN_BROWSER_SOUNDS[0].id);
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({
    __SINGLE__: true,
  });
  const [externalDragOver, setExternalDragOver] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const dragCounterRef = useRef(0);

  const uploadedItems: BrowserSoundItem[] = useMemo(
    () => project.samples.map((s, idx) => sampleToBrowserItem(s, idx)),
    [project.samples]
  );

  const allItems: BrowserSoundItem[] = useMemo(
    () => [...uploadedItems, ...BUILTIN_BROWSER_SOUNDS],
    [uploadedItems]
  );

  const showUploadedTree =
    category === 'All' || category === 'Uploaded' || category === 'Favorites';

  const folderTree = useMemo(() => {
    if (!showUploadedTree) return [];
    return buildSampleFolderTree(
      project.samples,
      query,
      category === 'Favorites',
      favorites
    );
  }, [category, favorites, project.samples, query, showUploadedTree]);

  const filteredBuiltins = useMemo(() => {
    if (category === 'Uploaded') return [];
    const q = query.trim().toLowerCase();
    return BUILTIN_BROWSER_SOUNDS.filter((item) => {
      if (category === 'Favorites' && !favorites.includes(item.id)) return false;
      if (category !== 'All' && category !== 'Favorites' && item.category !== category) {
        return false;
      }
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.pack.toLowerCase().includes(q) ||
        item.subtitle.toLowerCase().includes(q)
      );
    });
  }, [category, favorites, query]);

  const selectedItem =
    allItems.find((x) => x.id === selectedId) ??
    uploadedItems[0] ??
    filteredBuiltins[0] ??
    BUILTIN_BROWSER_SOUNDS[0];

  const handleAudition = (item: BrowserSoundItem) => {
    setSelectedId(item.id);
    if (item.sampleId) {
      audioEngine.auditionSample(item.sampleId);
    } else {
      audioEngine.auditionInstrument(item.instrument);
    }
  };

  const toDragPayload = (item: BrowserSoundItem): BrowserDragPayload => ({
    kind: item.sampleId ? 'sample' : 'instrument',
    name: item.name,
    color: item.color,
    instrument: item.instrument,
    sampleId: item.sampleId,
  });

  const handleDragStart = (e: React.DragEvent, item: BrowserSoundItem) => {
    const payload = toDragPayload(item);
    e.dataTransfer.setData('application/x-jeangbeat-sound', JSON.stringify(payload));
    e.dataTransfer.effectAllowed = 'copy';
  };

  const toggleFolder = (fullPath: string) => {
    setExpandedFolders((prev) => ({ ...prev, [fullPath]: !prev[fullPath] }));
  };

  const handleImportResult = (result: { imported: number; rootFolders: string[] }) => {
    if (result.imported === 0) return;
    setExpandedFolders((prev) => {
      const next = { ...prev };
      if (result.rootFolders.length > 0) {
        for (const root of result.rootFolders) {
          next[root] = true;
        }
      } else {
        next.__SINGLE__ = true;
      }
      return next;
    });
    if (category !== 'All' && category !== 'Uploaded') {
      setCategory('Uploaded');
    }
  };

  const handlePickFolder = async () => {
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') {
      folderInputRef.current?.click();
      return;
    }

    try {
      const picked = await JeangBeatFolderImport.pickFolder();
      if (picked.canceled) return;
      const items = picked.files.map((nativeFile) => ({
        relativePath: nativeFile.relativePath,
        file: {
          name: nativeFile.name,
          type: nativeFile.mimeType,
          arrayBuffer: async () => {
            const { data } = await JeangBeatFolderImport.readFile({ uri: nativeFile.uri });
            const binary = atob(data);
            const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
            return bytes.buffer;
          },
        },
      }));
      const result = await importAudioFiles(items);
      handleImportResult(result);
    } catch (error) {
      showToast(
        error instanceof Error ? `Folder import failed: ${error.message}` : 'Folder import failed',
        'error'
      );
    }
  };

  const isExternalFileDrag = (e: React.DragEvent) =>
    e.dataTransfer.types.includes('Files') &&
    !e.dataTransfer.types.includes('application/x-jeangbeat-sound') &&
    !e.dataTransfer.types.includes('application/x-jeangbeat-folder') &&
    !e.dataTransfer.types.includes('application/x-jeangbeat-track');

  const handleExternalDragEnter = (e: React.DragEvent) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    dragCounterRef.current += 1;
    setExternalDragOver(true);
  };

  const handleExternalDragOver = (e: React.DragEvent) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleExternalDragLeave = (e: React.DragEvent) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setExternalDragOver(false);
    }
  };

  const handleExternalDrop = async (e: React.DragEvent) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    dragCounterRef.current = 0;
    setExternalDragOver(false);
    const items = await extractDroppedAudioItems(e.dataTransfer);
    if (items.length > 0) {
      const res = await importAudioFiles(items);
      handleImportResult(res);
    }
  };

  const renderSoundRow = (item: BrowserSoundItem, indentPx = 10, allowDelete = false) => {
    const isFav = favorites.includes(item.id);
    const isSel = selectedItem?.id === item.id;
    const col = channelColor(item.color);

    return (
      <div
        key={item.id}
        draggable
        onDragStart={(e) => handleDragStart(e, item)}
        onClick={() => handleAudition(item)}
        style={{ paddingLeft: `${indentPx}px` }}
        className={`group pr-2 py-2 lg:py-1.5 flex items-center gap-1.5 cursor-pointer transition-colors ${
          isSel ? 'bg-[#222632]' : 'hover:bg-[#1A1E27]'
        }`}
      >
        <GripVertical className="hidden lg:block w-3 h-3 text-[#9AA1B2]/40 group-hover:text-[#9AA1B2] shrink-0 cursor-grab" />
        <span
          className="w-1 h-6 rounded-xs shrink-0"
          style={{ backgroundColor: col }}
        />
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium text-[#E8EAF0] truncate">
            {item.name}
          </div>
          <div className="text-[10px] text-[#9AA1B2] truncate font-mono tabular-nums">
            {allowDelete ? item.subtitle : `${item.pack} · ${item.subtitle}`}
          </div>
        </div>
        {allowDelete && item.sampleId && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              removeSample(item.sampleId!);
            }}
            title="Remove sample"
            aria-label={`Remove ${item.name}`}
            className="h-7 w-7 lg:h-6 lg:w-6 rounded flex items-center justify-center text-[#9AA1B2]/50 lg:opacity-0 lg:group-hover:opacity-100 hover:text-[#E5484D] transition-colors shrink-0"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        )}
        <button
          onClick={(e) => {
            e.stopPropagation();
            toggleFavorite(item.id);
          }}
          title={isFav ? 'Remove favorite' : 'Star favorite'}
          className={`h-8 w-8 lg:h-6 lg:w-6 rounded flex items-center justify-center transition-colors shrink-0 touch-manipulation ${
            isFav
              ? 'text-[#F2B33D]'
              : 'text-[#9AA1B2]/50 lg:opacity-0 lg:group-hover:opacity-100 hover:text-[#E8EAF0]'
          }`}
        >
          <Star className={`w-3.5 h-3.5 lg:w-3 lg:h-3 ${isFav ? 'fill-current' : ''}`} />
        </button>
        <button
          onClick={(e) => {
            e.stopPropagation();
            if (activeView === 'playlist') {
              handleDropSoundOnPlaylist(toDragPayload(item));
            } else {
              handleDropSoundOnChannelRack(toDragPayload(item));
            }
            if (window.innerWidth < 1024) setBrowserOpen(false);
          }}
          title={activeView === 'playlist' ? 'Add clip to Playlist' : 'Add to Channel Rack'}
          className={`h-8 w-8 lg:h-6 lg:w-6 rounded bg-[#222632] lg:bg-transparent flex items-center justify-center hover:bg-[#2E3342] shrink-0 touch-manipulation ${
            activeView === 'playlist'
              ? 'text-[#3DD6C6] lg:text-[#3DD6C6] hover:text-[#3DD6C6]'
              : 'text-[#F2B33D] lg:text-[#9AA1B2] hover:text-[#F2B33D]'
          }`}
        >
          <Plus className="w-4 h-4 lg:w-3.5 lg:h-3.5" />
        </button>
      </div>
    );
  };

  const renderFolderNode = (node: FolderTreeNode, depth = 0): React.ReactNode => {
    const isSearching = query.trim().length > 0;
    const isOpen = isSearching || Boolean(expandedFolders[node.fullPath]);
    const isRoot = depth === 0;
    const isSingleGroup = node.fullPath === '__SINGLE__';

    const folderSampleIds = collectFolderSampleIds(node);

    return (
      <div key={node.fullPath}>
        <div
          draggable={folderSampleIds.length > 0}
          onDragStart={(e) => {
            if (folderSampleIds.length === 0) return;
            e.stopPropagation();
            e.dataTransfer.setData(
              'application/x-jeangbeat-folder',
              JSON.stringify({
                folderPath: node.fullPath,
                name: node.name,
                sampleIds: folderSampleIds,
              })
            );
            e.dataTransfer.effectAllowed = 'copy';
          }}
          onClick={() => toggleFolder(node.fullPath)}
          style={{ paddingLeft: `${10 + depth * 14}px` }}
          className={`group pr-2 py-2 lg:py-1.5 flex items-center gap-1.5 cursor-pointer select-none transition-colors ${
            isRoot ? 'bg-[#181B22]/85 hover:bg-[#1E222D]' : 'hover:bg-[#1A1E27]'
          }`}
          title="Click to expand · Drag folder onto Playlist to drop pack clips"
        >
          {isOpen ? (
            <ChevronDown className="w-3.5 h-3.5 text-[#9AA1B2] shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-[#9AA1B2] shrink-0" />
          )}
          {isOpen ? (
            <FolderOpen
              className={`w-3.5 h-3.5 shrink-0 ${
                isSingleGroup
                  ? 'text-[#3DD6C6]'
                  : isRoot
                    ? 'text-[#F2B33D]'
                    : 'text-[#F2B33D]/75'
              }`}
            />
          ) : (
            <Folder
              className={`w-3.5 h-3.5 shrink-0 ${
                isSingleGroup
                  ? 'text-[#3DD6C6]'
                  : isRoot
                    ? 'text-[#F2B33D]'
                    : 'text-[#9AA1B2]'
              }`}
            />
          )}
          <span
            className={`text-xs truncate flex-1 ${
              isRoot ? 'font-semibold text-[#E8EAF0]' : 'font-medium text-[#E8EAF0]/90'
            }`}
          >
            {node.name}
          </span>
          <span className="font-mono tabular-nums text-[10px] text-[#9AA1B2] shrink-0">
            {node.totalCount}
          </span>
          {activeView === 'playlist' && folderSampleIds.length > 0 && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                dropFolderSamplesOnPlaylist(folderSampleIds);
                if (window.innerWidth < 1024) setBrowserOpen(false);
              }}
              title={`Drop ${folderSampleIds.length} sounds from "${node.name}" onto Playlist`}
              aria-label={`Add folder ${node.name} to Playlist`}
              className="h-7 w-7 lg:h-6 lg:w-6 rounded bg-[#222632] lg:bg-transparent flex items-center justify-center text-[#3DD6C6] hover:bg-[#2E3342] transition-colors shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            onClick={(e) => {
              e.stopPropagation();
              removeSoundPack(node.fullPath);
            }}
            title={`Remove ${node.name}`}
            aria-label={`Remove folder ${node.name}`}
            className="h-7 w-7 lg:h-6 lg:w-6 rounded flex items-center justify-center text-[#9AA1B2]/50 lg:opacity-0 lg:group-hover:opacity-100 hover:text-[#E5484D] hover:bg-[#2A1417]/60 transition-colors shrink-0"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>

        {isOpen && (
          <div className="divide-y divide-[#222632]/50">
            {node.children.map((child) => renderFolderNode(child, depth + 1))}
            {node.items.map((item) =>
              renderSoundRow(item, 22 + depth * 14, true)
            )}
          </div>
        )}
      </div>
    );
  };

  const hasAnyResults = folderTree.length > 0 || filteredBuiltins.length > 0;
  const folderInputExtraProps = {
    webkitdirectory: '',
    directory: '',
  } as React.InputHTMLAttributes<HTMLInputElement>;

  return (
    <>
      {/* Mobile / Tablet Slide-Over Backdrop (< lg) */}
      <div
        onClick={() => setBrowserOpen(false)}
        className="fixed inset-0 z-40 bg-black/60 backdrop-blur-[1px] lg:hidden"
        aria-hidden="true"
      />

      <aside
        onDragEnter={handleExternalDragEnter}
        onDragOver={handleExternalDragOver}
        onDragLeave={handleExternalDragLeave}
        onDrop={(e) => void handleExternalDrop(e)}
        className="fixed inset-y-0 left-0 z-50 w-[300px] max-w-[88vw] lg:static lg:z-auto lg:w-[276px] bg-[#14171D] border-r border-[#2E3342] flex flex-col shrink-0 h-full overflow-hidden shadow-2xl lg:shadow-none relative"
      >
        {/* External OS Folder / Audio Drop Overlay */}
        {externalDragOver && (
          <div className="absolute inset-0 z-30 bg-[#0F1115]/92 border-2 border-dashed border-[#F2B33D] flex flex-col items-center justify-center p-5 text-center pointer-events-none">
            <FolderPlus className="w-9 h-9 text-[#F2B33D] mb-2" />
            <div className="text-sm font-semibold text-[#E8EAF0]">
              Drop Sound Pack Folder
            </div>
            <p className="text-xs text-[#9AA1B2] mt-1">
              Nested subfolders and single WAV / MP3 / OGG files are preserved automatically
            </p>
          </div>
        )}

        {/* Header */}
        <div className="h-11 lg:h-10 px-2.5 border-b border-[#2E3342] flex items-center justify-between gap-1.5 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <Folder className="w-3.5 h-3.5 text-[#F2B33D] shrink-0" />
            <span className="text-xs font-semibold text-[#E8EAF0] tracking-tight truncate">
              Browser
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={() => void handlePickFolder()}
              title="Add Sound Pack folder (preserves subfolders like FL Studio)"
              className="h-7 lg:h-6 px-2 rounded bg-[#222632] hover:bg-[#2C3242] border border-[#F2B33D]/40 text-[11px] font-medium text-[#F2B33D] flex items-center gap-1 transition-colors whitespace-nowrap shrink-0"
            >
              <FolderPlus className="w-3 h-3 shrink-0" />
              <span>Folder</span>
            </button>
            <button
              onClick={() => fileInputRef.current?.click()}
              title="Add single or multiple audio files (WAV / MP3 / OGG)"
              className="h-7 lg:h-6 px-2 rounded bg-[#222632] hover:bg-[#2C3242] border border-[#2E3342] text-[11px] font-medium text-[#E8EAF0] flex items-center gap-1 transition-colors whitespace-nowrap shrink-0"
            >
              <Upload className="w-3 h-3 text-[#3DD6C6] shrink-0" />
              <span>Audio</span>
            </button>
            <button
              onClick={() => setBrowserOpen(false)}
              title="Close Browser"
              aria-label="Close Sound Browser"
              className="h-8 w-8 lg:h-6 lg:w-6 rounded flex items-center justify-center text-[#9AA1B2] hover:text-[#E8EAF0] hover:bg-[#222632] shrink-0"
            >
              <X className="w-4 h-4 lg:w-3.5 lg:h-3.5" />
            </button>
          </div>

          {/* Recursive Folder Picker Input */}
          <input
            ref={folderInputRef}
            type="file"
            multiple
            {...folderInputExtraProps}
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                void importAudioFiles(e.target.files).then(handleImportResult);
              }
              e.target.value = '';
            }}
          />

          {/* Single / Multi Audio File Picker Input */}
          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                void importAudioFiles(e.target.files).then(handleImportResult);
              }
              e.target.value = '';
            }}
          />
        </div>

        {/* Search & Category Tabs */}
        <div className="p-2.5 border-b border-[#2E3342] space-y-2 shrink-0">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#9AA1B2] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search packs, folders, 808s..."
              className="w-full h-8 lg:h-7 pl-8 pr-2 bg-[#0F1115] border border-[#2E3342] rounded text-xs text-[#E8EAF0] placeholder:text-[#9AA1B2]/60 focus:outline-none focus:border-[#F2B33D]"
            />
          </div>

          <div className="flex flex-wrap gap-1">
            {CATEGORIES.map((cat) => {
              const active = category === cat;
              return (
                <button
                  key={cat}
                  onClick={() => setCategory(cat)}
                  className={`px-2 py-1 lg:py-0.5 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-[#F2B33D] text-[#1A1400] font-semibold'
                      : 'bg-[#181B22] text-[#9AA1B2] hover:text-[#E8EAF0] border border-[#2E3342]/70'
                  }`}
                >
                  {cat}
                </button>
              );
            })}
          </div>
        </div>

        {/* Live Folder / Batch Import Progress */}
        {importProgress && (
          <div
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className="px-2.5 py-2 bg-[#181B22] border-b border-[#2E3342] space-y-1 shrink-0"
          >
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[#E8EAF0] truncate font-medium">
                Importing {importProgress.label}
              </span>
              <span className="font-mono tabular-nums text-[#F2B33D] shrink-0">
                {importProgress.done}/{importProgress.total}
              </span>
            </div>
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={Math.max(1, importProgress.total)}
              aria-valuenow={importProgress.done}
              aria-label={`Importing ${importProgress.label}`}
              className="h-1.5 bg-[#0F1115] rounded-xs overflow-hidden"
            >
              <div
                className="h-full bg-[#F2B33D] transition-all duration-150"
                style={{
                  width: `${Math.round(
                    (importProgress.done / Math.max(1, importProgress.total)) * 100
                  )}%`,
                }}
              />
            </div>
          </div>
        )}

        {/* Collapsible Folder Tree + Built-In Sound List */}
        <div className="flex-1 overflow-y-auto divide-y divide-[#222632]/70">
          {!hasAnyResults ? (
            <div className="p-5 text-center space-y-2.5">
              <Music className="w-6 h-6 text-[#9AA1B2]/40 mx-auto" />
              <p className="text-xs text-[#9AA1B2]">
                {category === 'Uploaded'
                  ? 'Add a Sound Pack folder or drop drum kits right here.'
                  : 'No matching sounds found.'}
              </p>
              {category === 'Uploaded' && (
                <div className="flex items-center justify-center gap-2">
                  <button
                    onClick={() => void handlePickFolder()}
                    className="px-3 py-1.5 rounded bg-[#F2B33D] hover:bg-[#F5C05B] text-xs font-semibold text-[#1A1400] flex items-center gap-1"
                  >
                    <FolderPlus className="w-3.5 h-3.5" />
                    <span>Add Folder</span>
                  </button>
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    className="px-3 py-1.5 rounded bg-[#222632] hover:bg-[#2E3342] text-xs font-medium text-[#E8EAF0]"
                  >
                    Add Audio
                  </button>
                </div>
              )}
            </div>
          ) : (
            <>
              {/* FL-Style Imported Sound Pack Folder Tree */}
              {folderTree.length > 0 && (
                <div className="divide-y divide-[#222632]/70">
                  {folderTree.map((rootNode) => renderFolderNode(rootNode, 0))}
                </div>
              )}

              {/* Built-In Kits & Synths */}
              {filteredBuiltins.length > 0 && (
                <div>
                  {folderTree.length > 0 && (
                    <div className="px-2.5 py-1.5 bg-[#12151B] text-[10px] font-medium text-[#9AA1B2] flex items-center justify-between">
                      <span>Built-In Kits & Synths</span>
                      <span className="font-mono tabular-nums">{filteredBuiltins.length}</span>
                    </div>
                  )}
                  <div className="divide-y divide-[#222632]/70">
                    {filteredBuiltins.map((item) => renderSoundRow(item, 10, false))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Bottom Audition Waveform Strip */}
        {selectedItem && (
          <div className="p-2.5 pb-safe bg-[#0F1115] border-t border-[#2E3342] shrink-0 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] font-semibold text-[#E8EAF0] truncate">
                  {selectedItem.name}
                </div>
                <div className="text-[10px] text-[#9AA1B2] truncate">
                  {activeView === 'playlist'
                    ? 'Drag sound or folder to Playlist · Tap + to add clip'
                    : 'Drop folders here · Drag sound or tap + to add'}
                </div>
              </div>
              <button
                onClick={() => handleAudition(selectedItem)}
                title="Preview sound"
                className="h-7 w-7 rounded bg-[#222632] hover:bg-[#F2B33D] hover:text-[#1A1400] text-[#F2B33D] flex items-center justify-center transition-colors shrink-0"
              >
                <Volume2 className="w-3.5 h-3.5" />
              </button>
            </div>
            <div
              onClick={() => handleAudition(selectedItem)}
              className="h-9 bg-[#14171D] border border-[#262A36] rounded px-1.5 flex items-center gap-[2px] cursor-pointer overflow-hidden"
            >
              {selectedItem.peaks.slice(0, 44).map((peak, i) => (
                <div
                  key={i}
                  className="flex-1 rounded-xs transition-all"
                  style={{
                    height: `${Math.max(12, Math.round(peak * 100))}%`,
                    backgroundColor: channelColor(selectedItem.color),
                    opacity: 0.85,
                  }}
                />
              ))}
            </div>
          </div>
        )}
      </aside>
    </>
  );
};
