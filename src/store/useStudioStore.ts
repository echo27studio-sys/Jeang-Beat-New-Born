import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Channel,
  Clip,
  Instrument,
  PlayMode,
  Project,
  ROOT_PITCH,
  SampleAsset,
  StudioView,
  TICKS_PER_BAR,
  TICKS_PER_BEAT,
  TICKS_PER_STEP,
  formatTickPosition,
  patternLengthTicks,
} from '../model/types';
import {
  createDemoProject,
  createEmptyProject,
  createKhmerGrooveProject,
} from '../model/defaults';
import {
  addChannelToProject,
  createNoteId,
  getActivePattern,
  parseJbeat,
  quantizeTick,
  serializeJbeat,
  updatePatternNotes,
} from '../model/operations';
import {
  normalizeSampleLookupKey,
  parseJbeatFile,
  serializeJbeatWithSamples,
} from '../model/jbeatCodec';
import {
  arrayBufferToBase64,
  deleteSampleBuffersFromDb,
  encodeAudioBufferToWav,
  extractPeaksFromAudioBuffer,
  findSampleBufferByNameInDb,
  loadSampleBufferFromDb,
  parseFileBpmAndKey,
  saveSampleBufferToDb,
} from '../model/sampleDb';
import { saveOrShareFile } from '../model/platformExport';
import { audioEngine } from '../audio/audioEngine';
import {
  drumInstrumentCacheKey,
  drumSampleCacheId,
  shouldRenderDrumDropAsAudio,
} from '../model/drumClip';

const AUTOSAVE_KEY = 'jeang_beat_3_autosave_v1';
const FAVORITES_KEY = 'jeang_beat_3_favorites_v1';
const QUICKSTART_DISMISSED_KEY = 'jeang_beat_3_quickstart_dismissed_v1';
const METRONOME_VOLUME_KEY = 'jeang_beat_3_metronome_volume_v1';
const MAX_HISTORY = 50;

export interface BrowserDragPayload {
  kind: 'instrument' | 'sample';
  name: string;
  color: number;
  instrument: Instrument;
  sampleId?: string;
}

export interface ToastMessage {
  id: number;
  text: string;
  tone?: 'gold' | 'info' | 'error';
}

export interface AudioImportItem {
  file: Pick<File, 'name' | 'type' | 'arrayBuffer'>;
  relativePath?: string;
}

export interface ImportProgress {
  done: number;
  total: number;
  label: string;
}

const AUDIO_FILE_EXT_RE = /\.(wav|mp3|ogg|m4a|flac|aac|aif|aiff|webm|opus)$/i;

function isSupportedAudioFile(file: Pick<File, 'name' | 'type'>, relativePath?: string): boolean {
  const name = file.name || '';
  if (!name || name.startsWith('.')) return false;
  if (relativePath && /(^|\/)(__MACOSX|\.)/.test(relativePath)) return false;
  if (file.type && file.type.startsWith('audio/')) return true;
  return AUDIO_FILE_EXT_RE.test(name);
}

function extractFolderMetadata(relativePath?: string): {
  packName?: string;
  folderPath?: string;
} {
  if (!relativePath) return {};
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length <= 1) return {};
  const dirParts = parts.slice(0, -1);
  return {
    packName: dirParts[0],
    folderPath: dirParts.join('/'),
  };
}

function loadInitialProject(): Project {
  try {
    const raw = localStorage.getItem(AUTOSAVE_KEY);
    if (raw) {
      const parsed = parseJbeat(raw);
      if (parsed.channels.length > 0 && parsed.patterns.length > 0) {
        return parsed;
      }
    }
  } catch {
    // fallback to demo
  }
  return createDemoProject();
}

export function useStudioStore() {
  const [project, setProjectRaw] = useState<Project>(loadInitialProject);
  const [undoStack, setUndoStack] = useState<Project[]>([]);
  const [redoStack, setRedoStack] = useState<Project[]>([]);

  const [activeView, setActiveViewRaw] = useState<StudioView>('pattern');
  const [selectedChannelId, setSelectedChannelId] = useState<number>(() => {
    const p = loadInitialProject();
    return p.channels[7]?.id ?? p.channels[0]?.id ?? 1; // default to 808 for Piano Roll convenience
  });
  const [selectedPlaylistTrackId, setSelectedPlaylistTrackId] = useState<number>(() => {
    const p = loadInitialProject();
    return p.song.tracks[0]?.id ?? 1;
  });
  const [selectedMixerTrack, setSelectedMixerTrack] = useState<number>(4); // 808 Sub (shows sidechain + sat)
  const [editingChannelId, setEditingChannelId] = useState<number | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [countInBeat, setCountInBeat] = useState<number | null>(null);
  const [playMode, setPlayModeState] = useState<PlayMode>('PAT');
  const [metronome, setMetronomeState] = useState(false);
  const [metronomeVolume, setMetronomeVolumeState] = useState(() => {
    try {
      const saved = localStorage.getItem(METRONOME_VOLUME_KEY);
      const parsed = saved === null ? 0.65 : Number(saved);
      return Number.isFinite(parsed) ? Math.max(0, Math.min(1, parsed)) : 0.65;
    } catch {
      return 0.65;
    }
  });
  const [playheadTick, setPlayheadTick] = useState(0);

  const [browserOpen, setBrowserOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const [performPadsOpen, setPerformPadsOpen] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [favorites, setFavorites] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(FAVORITES_KEY);
      return saved ? JSON.parse(saved) : ['builtin_kick_punch', 'builtin_808_glide', 'builtin_khmer_chhing'];
    } catch {
      return [];
    }
  });
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(null);
  const [quickStartOpen, setQuickStartOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(QUICKSTART_DISMISSED_KEY) !== '1';
    } catch {
      return true;
    }
  });

  const projectRef = useRef(project);
  projectRef.current = project;
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const playModeRef = useRef(playMode);
  playModeRef.current = playMode;
  const playheadTickRef = useRef(playheadTick);
  playheadTickRef.current = playheadTick;
  const countInBeatRef = useRef(countInBeat);
  countInBeatRef.current = countInBeat;
  const pausedByLifecycleRef = useRef(false);
  const countInTimersRef = useRef<number[]>([]);
  const drumRenderPromisesRef = useRef(new Map<string, Promise<SampleAsset>>());

  const clearCountIn = useCallback(() => {
    for (const id of countInTimersRef.current) {
      window.clearTimeout(id);
    }
    countInTimersRef.current = [];
    setCountInBeat(null);
  }, []);

  useEffect(() => clearCountIn, [clearCountIn]);

  const showToast = useCallback((text: string, tone: ToastMessage['tone'] = 'gold') => {
    const id = Date.now();
    setToast({ id, text, tone });
    window.setTimeout(() => {
      setToast((curr) => (curr?.id === id ? null : curr));
    }, tone === 'error' ? 5500 : 3000);
  }, []);

  // Hydrate uploaded samples from IndexedDB on mount and whenever project.samples changes
  const samplesSig = project.samples.map((s) => s.id).join('|');
  useEffect(() => {
    let active = true;
    (async () => {
      for (const sample of projectRef.current.samples) {
        if (audioEngine.hasSampleBuffer(sample.id)) continue;
        let buf = await loadSampleBufferFromDb(sample.id);
        if (!buf && sample.name) {
          buf = await findSampleBufferByNameInDb(sample.name);
        }
        if (buf && active) {
          try {
            await audioEngine.decodeAndRegisterSample(sample.id, buf);
          } catch {
            // ignore corrupted sample
          }
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [samplesSig]);

  // Sync project to Web Audio Engine (smooth live param updates unless FX topology changes) & debounced autosave
  useEffect(() => {
    audioEngine.syncProject(project, false);
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(AUTOSAVE_KEY, serializeJbeat(project));
      } catch {
        // ignore quota errors
      }
    }, 450);
    return () => clearTimeout(timer);
  }, [project]);

  useEffect(() => {
    audioEngine.setMetronome(metronome);
  }, [metronome]);

  const setMetronomeVolume = useCallback((volume: number) => {
    const safe = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0.65;
    setMetronomeVolumeState(safe);
  }, []);

  useEffect(() => {
    audioEngine.setMetronomeVolume(metronomeVolume);
    try {
      localStorage.setItem(METRONOME_VOLUME_KEY, String(metronomeVolume));
    } catch {
      // Audio preference remains available for this session even if storage is unavailable.
    }
  }, [metronomeVolume]);

  // 60fps Playhead synchronization loop while playing
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    const tick = () => {
      setPlayheadTick(audioEngine.getPlayheadTick());
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying]);

  const commitProject = useCallback(
    (updater: Project | ((prev: Project) => Project), recordHistory = true) => {
      setProjectRaw((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        if (next === prev) return prev;
        if (recordHistory) {
          setUndoStack((stack) => [...stack.slice(-(MAX_HISTORY - 1)), prev]);
          setRedoStack([]);
        }
        return next;
      });
    },
    []
  );

  const undo = useCallback(() => {
    setUndoStack((stack) => {
      if (stack.length === 0) return stack;
      const previous = stack[stack.length - 1];
      setRedoStack((r) => [...r.slice(-(MAX_HISTORY - 1)), projectRef.current]);
      setProjectRaw(previous);
      showToast('Undo', 'info');
      return stack.slice(0, -1);
    });
  }, [showToast]);

  const redo = useCallback(() => {
    setRedoStack((stack) => {
      if (stack.length === 0) return stack;
      const next = stack[stack.length - 1];
      setUndoStack((u) => [...u.slice(-(MAX_HISTORY - 1)), projectRef.current]);
      setProjectRaw(next);
      showToast('Redo', 'info');
      return stack.slice(0, -1);
    });
  }, [showToast]);

  const dismissQuickStart = useCallback(() => {
    setQuickStartOpen(false);
    try {
      localStorage.setItem(QUICKSTART_DISMISSED_KEY, '1');
    } catch {
      // ignore
    }
  }, []);

  const pausePlayback = useCallback(() => {
    clearCountIn();
    const pausedTick = audioEngine.pause();
    playheadTickRef.current = pausedTick;
    setPlayheadTick(pausedTick);
    setIsPlaying(false);
    setIsRecording(false);
    return pausedTick;
  }, [clearCountIn]);

  const togglePlay = useCallback(() => {
    if (isPlayingRef.current) {
      pausePlayback();
      return;
    }
    clearCountIn();
    pausedByLifecycleRef.current = false;
    const resumeTick = Math.max(0, Math.floor(playheadTickRef.current));
    audioEngine.syncProject(projectRef.current, false);
    audioEngine.setPlayMode(playModeRef.current);
    audioEngine.start(resumeTick);
    setIsPlaying(true);
  }, [clearCountIn, pausePlayback]);

  const stopPlayback = useCallback(() => {
    clearCountIn();
    pausedByLifecycleRef.current = false;
    audioEngine.stop();
    setIsPlaying(false);
    setIsRecording(false);
    playheadTickRef.current = 0;
    setPlayheadTick(0);
  }, [clearCountIn]);

  const seekTo = useCallback((tick: number) => {
    const safe = Math.max(0, Math.floor(tick));
    playheadTickRef.current = safe;
    setPlayheadTick(safe);
    audioEngine.seekTick(safe);
  }, []);

  const setPlayMode = useCallback((mode: PlayMode) => {
    playModeRef.current = mode;
    setPlayModeState(mode);
    audioEngine.setPlayMode(mode);
    playheadTickRef.current = 0;
    setPlayheadTick(0);
  }, []);

  // Safe mobile/Android lifecycle handling: pause at exact playhead on background,
  // screen lock, or OS audio-focus interruption and restore paused state cleanly on return.
  useEffect(() => {
    const pauseForBackground = () => {
      if (isPlayingRef.current || countInBeatRef.current !== null) {
        pausePlayback();
        pausedByLifecycleRef.current = true;
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        pauseForBackground();
      } else if (document.visibilityState === 'visible') {
        void audioEngine.resumeContext();
        if (pausedByLifecycleRef.current) {
          pausedByLifecycleRef.current = false;
          showToast(
            `Paused at ${formatTickPosition(playheadTickRef.current)} — press Play to resume`,
            'info'
          );
        }
      }
    };

    const unsubscribeAudioState = audioEngine.onContextStateChange((state) => {
      if ((state === 'suspended' || (state as string) === 'interrupted') && isPlayingRef.current) {
        pauseForBackground();
      }
    });

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', pauseForBackground);
    return () => {
      unsubscribeAudioState();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', pauseForBackground);
    };
  }, [pausePlayback, showToast]);

  const setActiveView = useCallback(
    (view: StudioView) => {
      setActiveViewRaw(view);
      if (view === 'playlist') {
        setPlayMode('SONG');
      } else if (view === 'pattern' || view === 'pianoroll') {
        setPlayMode('PAT');
      }
    },
    [setPlayMode]
  );

  const toggleRecord = useCallback(() => {
    // Cancel active count-in if tapped again
    if (countInBeat !== null) {
      clearCountIn();
      setIsRecording(false);
      return;
    }

    if (isRecording) {
      setIsRecording(false);
      return;
    }

    if (isPlaying) {
      setIsRecording(true);
      showToast('Recording armed', 'info');
      return;
    }

    // Stopped -> 4-beat tempo-synced count-in before recording on Beat 1
    clearCountIn();
    const beatMs = (60 / Math.max(10, projectRef.current.tempo)) * 1000;
    setPlayModeState('PAT');
    audioEngine.setPlayMode('PAT');
    setCountInBeat(1);
    audioEngine.playCountInClick(true);

    const timers: number[] = [];
    for (let beat = 2; beat <= 4; beat++) {
      timers.push(
        window.setTimeout(() => {
          setCountInBeat(beat);
          audioEngine.playCountInClick(false);
        }, Math.round((beat - 1) * beatMs))
      );
    }

    timers.push(
      window.setTimeout(() => {
        countInTimersRef.current = [];
        setCountInBeat(null);
        setIsRecording(true);
        audioEngine.syncProject(projectRef.current, false);
        audioEngine.setPlayMode('PAT');
        audioEngine.start(0);
        setIsPlaying(true);
      }, Math.round(4 * beatMs))
    );

    countInTimersRef.current = timers;
  }, [clearCountIn, countInBeat, isPlaying, isRecording, showToast]);

  const recordLiveHit = useCallback(
    (
      channel: Channel,
      pitch = ROOT_PITCH,
      velocity = 108,
      options: { autoGlide?: boolean; slide?: boolean } = {}
    ) => {
      audioEngine.triggerChannelLive(channel, pitch, velocity, 0.35, {
        autoGlide: options.autoGlide,
      });
      if (!isRecording || !isPlaying) return;

      const proj = projectRef.current;
      const pat = getActivePattern(proj);
      if (!pat) return;

      const rawTick = audioEngine.getPlayheadTick() % patternLengthTicks(pat);
      const snappedTick = quantizeTick(rawTick, pat.stepTicks) % patternLengthTicks(pat);
      const existing = pat.notes[channel.id] ?? [];
      const alreadyThere = existing.some(
        (n) => Math.abs(n.startTick - snappedTick) < 6 && n.pitch === pitch
      );
      if (alreadyThere) return;

      const newNote = {
        id: createNoteId(),
        startTick: snappedTick,
        durationTicks: pat.stepTicks,
        pitch,
        velocity,
        pan: 0,
        finePitch: 0,
        ...(options.slide ? { slide: true } : {}),
      };
      commitProject(
        (p) => updatePatternNotes(p, pat.id, channel.id, [...(getActivePattern(p).notes[channel.id] ?? []), newNote]),
        false
      );
    },
    [commitProject, isPlaying, isRecording]
  );

  // Import local audio files or entire Sound Pack folders (preserving nested subfolders)
  const importAudioFiles = useCallback(
    async (
      files: FileList | File[] | AudioImportItem[]
    ): Promise<{ imported: number; rootFolders: string[]; assets: SampleAsset[] }> => {
      const rawItems: AudioImportItem[] = Array.from(
        files as ArrayLike<File | AudioImportItem>
      ).map((entry) => {
        if ('file' in entry) return entry;
        if (typeof File !== 'undefined' && entry instanceof File) {
          const rel = (entry as File & { webkitRelativePath?: string }).webkitRelativePath || undefined;
          return { file: entry, relativePath: rel };
        }
        return { file: entry as File };
      });

      const audioItems = rawItems.filter(({ file, relativePath }) =>
        isSupportedAudioFile(file, relativePath)
      );

      if (audioItems.length === 0) {
        showToast('No supported audio files found (.wav, .mp3, .ogg, .m4a, .flac)', 'error');
        return { imported: 0, rootFolders: [], assets: [] };
      }

      const rootFoldersSet = new Set<string>();
      for (const item of audioItems) {
        const { packName } = extractFolderMetadata(item.relativePath);
        if (packName) rootFoldersSet.add(packName);
      }

      const primaryLabel =
        rootFoldersSet.size === 1
          ? Array.from(rootFoldersSet)[0]
          : rootFoldersSet.size > 1
            ? `${rootFoldersSet.size} sound packs`
            : audioItems.length === 1
              ? audioItems[0].file.name
              : `${audioItems.length} audio files`;

      const importedAssets: SampleAsset[] = [];
      let failedCount = 0;

      if (audioItems.length > 1) {
        setImportProgress({ done: 0, total: audioItems.length, label: primaryLabel });
      }

      // Track any existing project samples missing audio buffers so importing a pack auto-relinks them
      const missingByName = new Map<string, SampleAsset[]>();
      for (const existingSample of projectRef.current.samples) {
        if (!audioEngine.hasSampleBuffer(existingSample.id)) {
          const key = normalizeSampleLookupKey(existingSample.name);
          if (key) {
            const list = missingByName.get(key) ?? [];
            list.push(existingSample);
            missingByName.set(key, list);
          }
        }
      }

      let relinkedCount = 0;
      const relinkedMeta = new Map<string, { durationSec: number; sampleRate: number; peaks: number[] }>();

      for (let i = 0; i < audioItems.length; i++) {
        const { file, relativePath } = audioItems[i];
        try {
          const arrBuf = await file.arrayBuffer();
          const sampleId = `smp_${Date.now().toString(36)}_${i.toString(36)}_${Math.random()
            .toString(36)
            .slice(2, 6)}`;
          const decoded = await audioEngine.decodeAndRegisterSample(sampleId, arrBuf);
          const peaks = extractPeaksFromAudioBuffer(decoded, 48);
          const cleanName = file.name.replace(/\.[^.]+$/, '');
          await saveSampleBufferToDb(sampleId, arrBuf, cleanName);

          // Auto-relink any missing sample IDs from an opened .jbeat matching this filename
          const nameKey = normalizeSampleLookupKey(cleanName);
          const toRelink = missingByName.get(nameKey);
          if (toRelink && toRelink.length > 0) {
            for (const missingSample of toRelink) {
              audioEngine.registerSampleBuffer(missingSample.id, decoded);
              await saveSampleBufferToDb(missingSample.id, arrBuf, missingSample.name);
              relinkedMeta.set(missingSample.id, {
                durationSec: decoded.duration,
                sampleRate: decoded.sampleRate,
                peaks,
              });
              relinkedCount++;
            }
            missingByName.delete(nameKey);
          }

          const { bpm, key } = parseFileBpmAndKey(cleanName);
          const { packName, folderPath } = extractFolderMetadata(relativePath);

          importedAssets.push({
            id: sampleId,
            name: cleanName,
            durationSec: decoded.duration,
            sampleRate: decoded.sampleRate,
            peaks,
            category: 'Uploaded',
            packName,
            folderPath,
            bpm,
            key,
          });
        } catch {
          failedCount++;
        }

        if (audioItems.length > 1) {
          setImportProgress({ done: i + 1, total: audioItems.length, label: primaryLabel });
          if ((i + 1) % 4 === 0) {
            await new Promise((r) => window.setTimeout(r, 0));
          }
        }
      }

      setImportProgress(null);

      if (importedAssets.length > 0) {
        commitProject((prev) => ({
          ...prev,
          samples: [
            ...importedAssets,
            ...prev.samples.map((s) => {
              const updated = relinkedMeta.get(s.id);
              return updated ? { ...s, ...updated } : s;
            }),
          ],
        }));

        const rootFolders = Array.from(rootFoldersSet);
        const relinkSuffix =
          relinkedCount > 0 ? ` · Relinked ${relinkedCount} missing .jbeat sample${relinkedCount > 1 ? 's' : ''}` : '';
        if (rootFolders.length === 1) {
          showToast(
            `Imported "${rootFolders[0]}" (${importedAssets.length} sample${
              importedAssets.length > 1 ? 's' : ''
            })${relinkSuffix}`
          );
        } else if (rootFolders.length > 1) {
          showToast(
            `Imported ${rootFolders.length} folders (${importedAssets.length} samples)${relinkSuffix}`
          );
        } else {
          showToast(
            `Imported ${importedAssets.length} audio sample${
              importedAssets.length > 1 ? 's' : ''
            } to Browser${relinkSuffix}`
          );
        }
        return { imported: importedAssets.length, rootFolders, assets: importedAssets };
      }

      if (failedCount > 0) {
        showToast(`Could not decode ${failedCount} audio file${failedCount > 1 ? 's' : ''}`, 'error');
      }
      return { imported: 0, rootFolders: [], assets: [] };
    },
    [commitProject, showToast]
  );

  const removeSoundPack = useCallback(
    (folderPathPrefix: string) => {
      const current = projectRef.current.samples;
      const toRemove =
        folderPathPrefix === '__SINGLE__'
          ? current.filter((s) => !s.folderPath)
          : current.filter(
              (s) =>
                s.folderPath === folderPathPrefix ||
                (s.folderPath?.startsWith(`${folderPathPrefix}/`) ?? false)
            );

      if (toRemove.length === 0) return;
      const removeIds = new Set(toRemove.map((s) => s.id));

      commitProject((prev) => ({
        ...prev,
        samples: prev.samples.filter((s) => !removeIds.has(s.id)),
      }));
      void deleteSampleBuffersFromDb(Array.from(removeIds));

      const label =
        folderPathPrefix === '__SINGLE__'
          ? 'Single Uploads'
          : folderPathPrefix.split('/').pop() || folderPathPrefix;
      showToast(`Removed "${label}" (${toRemove.length} sample${toRemove.length > 1 ? 's' : ''})`, 'info');
    },
    [commitProject, showToast]
  );

  const removeSample = useCallback(
    (sampleId: string) => {
      const target = projectRef.current.samples.find((s) => s.id === sampleId);
      if (!target) return;
      commitProject((prev) => ({
        ...prev,
        samples: prev.samples.filter((s) => s.id !== sampleId),
      }));
      void deleteSampleBuffersFromDb([sampleId]);
      showToast(`Removed "${target.name}"`, 'info');
    },
    [commitProject, showToast]
  );

  const toggleFavorite = useCallback((itemId: string) => {
    setFavorites((prev) => {
      const next = prev.includes(itemId)
        ? prev.filter((x) => x !== itemId)
        : [...prev, itemId];
      try {
        localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  // Drag-and-drop helpers from Sound Browser
  const handleDropSoundOnChannelRack = useCallback(
    (payload: BrowserDragPayload, targetChannelId?: number) => {
      if (targetChannelId !== undefined) {
        commitProject((prev) => ({
          ...prev,
          channels: prev.channels.map((ch) =>
            ch.id === targetChannelId
              ? { ...ch, name: payload.name, instrument: payload.instrument }
              : ch
          ),
        }));
        showToast(`Replaced channel with "${payload.name}"`);
      } else {
        commitProject((prev) => {
          const { project: next, channel } = addChannelToProject(
            prev,
            payload.name,
            payload.instrument,
            undefined,
            payload.color
          );
          setSelectedChannelId(channel.id);
          return next;
        });
        showToast(`Added "${payload.name}" to Channel Rack`);
      }
    },
    [commitProject, showToast]
  );

  const handleDropSoundOnMixerTrack = useCallback(
    (payload: BrowserDragPayload, mixerTrackIndex: number) => {
      const safeInsert = mixerTrackIndex === 0 ? 1 : mixerTrackIndex;
      commitProject((prev) => {
        const { project: next, channel } = addChannelToProject(
          prev,
          payload.name,
          payload.instrument,
          safeInsert,
          payload.color
        );
        setSelectedChannelId(channel.id);
        return next;
      });
      showToast(`Added "${payload.name}" routed to Insert ${safeInsert}`);
    },
    [commitProject, showToast]
  );

  const ensureBuiltinDrumSample = useCallback(
    async (payload: BrowserDragPayload): Promise<SampleAsset> => {
      const sourceInstrumentKey = drumInstrumentCacheKey(payload.instrument);
      if (!sourceInstrumentKey || payload.instrument.type !== 'drum') {
        throw new Error('Only built-in drum one-shots can be rendered as audio clips');
      }

      const renderAndCache = async (sampleId: string): Promise<AudioBuffer> => {
        const wav = await audioEngine.renderDrumInstrumentToWav(payload.instrument);
        const wavBytes = await wav.arrayBuffer();
        const rendered = await audioEngine.decodeAndRegisterSample(sampleId, wavBytes);
        await saveSampleBufferToDb(sampleId, wavBytes, payload.name);
        return rendered;
      };

      const existing = projectRef.current.samples.find(
        (sample) => sample.sourceInstrumentKey === sourceInstrumentKey
      );
      if (existing) {
        if (!audioEngine.hasSampleBuffer(existing.id)) {
          const saved = await loadSampleBufferFromDb(existing.id);
          if (saved) {
            await audioEngine.decodeAndRegisterSample(existing.id, saved);
          } else {
            await renderAndCache(existing.id);
          }
        }
        return existing;
      }

      const pending = drumRenderPromisesRef.current.get(sourceInstrumentKey);
      if (pending) return pending;

      const renderPromise = (async () => {
        const sampleId = drumSampleCacheId(payload.instrument);
        if (!sampleId) throw new Error('Could not create a stable sample ID for this drum sound');
        const rendered = await renderAndCache(sampleId);
        const sample: SampleAsset = {
          id: sampleId,
          name: payload.name,
          durationSec: rendered.duration,
          sampleRate: rendered.sampleRate,
          peaks: extractPeaksFromAudioBuffer(rendered, 48),
          category: 'Drums',
          sourceInstrumentKey,
        };
        commitProject((prev) =>
          prev.samples.some((item) => item.sourceInstrumentKey === sourceInstrumentKey)
            ? prev
            : { ...prev, samples: [sample, ...prev.samples] }
        );
        return sample;
      })();
      drumRenderPromisesRef.current.set(sourceInstrumentKey, renderPromise);
      try {
        return await renderPromise;
      } finally {
        if (drumRenderPromisesRef.current.get(sourceInstrumentKey) === renderPromise) {
          drumRenderPromisesRef.current.delete(sourceInstrumentKey);
        }
      }
    },
    [commitProject]
  );

  const handleDropSoundOnPlaylist = useCallback(
    function addPlaylistSound(
      payload: BrowserDragPayload,
      trackId?: number,
      startTick?: number
    ) {
      if (shouldRenderDrumDropAsAudio(payload.instrument, payload.sampleId)) {
        void ensureBuiltinDrumSample(payload)
          .then((sample) =>
            addPlaylistSound({ ...payload, kind: 'sample', sampleId: sample.id }, trackId, startTick)
          )
          .catch((error) => {
            showToast(
              error instanceof Error ? `Could not create drum clip: ${error.message}` : 'Could not create drum clip',
              'error'
            );
          });
        return;
      }

      const proj = projectRef.current;
      const resolvedTrack =
        (trackId !== undefined ? proj.song.tracks.find((t) => t.id === trackId) : undefined) ??
        proj.song.tracks.find((t) => t.id === selectedPlaylistTrackId) ??
        proj.song.tracks[0];
      if (!resolvedTrack) return;

      const targetTrackId = resolvedTrack.id;
      const trackClips = proj.song.clips.filter((c) => c.trackId === targetTrackId);
      const nextFreeTick =
        trackClips.length > 0
          ? Math.ceil(
              Math.max(...trackClips.map((c) => c.startTick + c.lengthTicks)) / TICKS_PER_BEAT
            ) * TICKS_PER_BEAT
          : 0;
      const dropTick = Math.max(0, startTick ?? nextFreeTick);

      if (payload.sampleId) {
        const sample = proj.samples.find((s) => s.id === payload.sampleId);
        const secPerTick = 60 / proj.tempo / TICKS_PER_BEAT;
        const lengthTicks = sample
          ? Math.max(TICKS_PER_STEP, Math.round(sample.durationSec / secPerTick))
          : TICKS_PER_BAR;

        commitProject((prev) => ({
          ...prev,
          nextId: prev.nextId + 1,
          song: {
            ...prev.song,
            clips: [
              ...prev.song.clips,
              {
                type: 'audio',
                id: prev.nextId,
                trackId: targetTrackId,
                startTick: dropTick,
                lengthTicks,
                sampleId: payload.sampleId!,
                name: payload.name,
                gain: 0.9,
                color: payload.color,
                muted: false,
              },
            ],
          },
        }));
        setSelectedPlaylistTrackId(targetTrackId);
        showToast(`Added "${payload.name}" to ${resolvedTrack.name}`);
      } else {
        // Built-in instrument dragged or added to Playlist -> create channel + quick 1-bar pattern clip
        commitProject((prev) => {
          const { project: pWithCh, channel } = addChannelToProject(
            prev,
            payload.name,
            payload.instrument,
            undefined,
            payload.color
          );
          const patId = pWithCh.nextId;
          const clipId = pWithCh.nextId + 1;
          const newPattern = {
            id: patId,
            name: payload.name,
            color: payload.color,
            lengthSteps: 16,
            stepTicks: TICKS_PER_STEP,
            notes: {
              [channel.id]: [
                {
                  id: createNoteId(),
                  startTick: 0,
                  durationTicks: TICKS_PER_STEP * 2,
                  pitch: payload.instrument.type === 'bass808' ? 36 : ROOT_PITCH,
                  velocity: 105,
                  pan: 0,
                  finePitch: 0,
                },
              ],
            },
          };
          return {
            ...pWithCh,
            nextId: pWithCh.nextId + 2,
            patterns: [...pWithCh.patterns, newPattern],
            song: {
              ...pWithCh.song,
              clips: [
                ...pWithCh.song.clips,
                {
                  type: 'pattern',
                  id: clipId,
                  trackId: targetTrackId,
                  startTick: dropTick,
                  lengthTicks: TICKS_PER_BAR,
                  patternId: patId,
                  muted: false,
                },
              ],
            },
          };
        });
        setSelectedPlaylistTrackId(targetTrackId);
        showToast(`Added "${payload.name}" clip to ${resolvedTrack.name}`);
      }
    },
    [commitProject, ensureBuiltinDrumSample, selectedPlaylistTrackId, showToast]
  );

  // Place multiple SampleAssets sequentially onto a Playlist track
  const placeSamplesOnPlaylist = useCallback(
    (samplesToPlace: SampleAsset[], trackId?: number, startTick?: number) => {
      if (samplesToPlace.length === 0) return;
      const proj = projectRef.current;
      const resolvedTrack =
        (trackId !== undefined ? proj.song.tracks.find((t) => t.id === trackId) : undefined) ??
        proj.song.tracks.find((t) => t.id === selectedPlaylistTrackId) ??
        proj.song.tracks[0];
      if (!resolvedTrack) return;

      const targetTrackId = resolvedTrack.id;
      const secPerTick = 60 / proj.tempo / TICKS_PER_BEAT;
      const existingOnTrack = proj.song.clips.filter((c) => c.trackId === targetTrackId);
      let cursor =
        startTick !== undefined
          ? Math.max(0, startTick)
          : existingOnTrack.length > 0
            ? Math.ceil(
                Math.max(...existingOnTrack.map((c) => c.startTick + c.lengthTicks)) / TICKS_PER_BEAT
              ) * TICKS_PER_BEAT
            : 0;

      commitProject((prev) => {
        let nextId = prev.nextId;
        const newClips: Clip[] = [];
        samplesToPlace.forEach((sample, idx) => {
          const lengthTicks = Math.max(TICKS_PER_STEP, Math.round(sample.durationSec / secPerTick));
          newClips.push({
            type: 'audio',
            id: nextId++,
            trackId: targetTrackId,
            startTick: cursor,
            lengthTicks,
            sampleId: sample.id,
            name: sample.name,
            gain: 0.9,
            color: (idx + 3) % 8,
            muted: false,
          });
          cursor += Math.max(TICKS_PER_BEAT, Math.ceil(lengthTicks / TICKS_PER_BEAT) * TICKS_PER_BEAT);
        });

        return {
          ...prev,
          nextId,
          song: {
            ...prev.song,
            clips: [...prev.song.clips, ...newClips],
          },
        };
      });

      setSelectedPlaylistTrackId(targetTrackId);
      showToast(
        samplesToPlace.length === 1
          ? `Added "${samplesToPlace[0].name}" to ${resolvedTrack.name}`
          : `Added ${samplesToPlace.length} audio clips to ${resolvedTrack.name}`
      );
    },
    [commitProject, selectedPlaylistTrackId, showToast]
  );

  const dropFolderSamplesOnPlaylist = useCallback(
    (sampleIds: string[], trackId?: number, startTick?: number) => {
      const byId = new Map(projectRef.current.samples.map((s) => [s.id, s]));
      const list = sampleIds
        .map((id) => byId.get(id))
        .filter((s): s is SampleAsset => Boolean(s));
      placeSamplesOnPlaylist(list, trackId, startTick);
    },
    [placeSamplesOnPlaylist]
  );

  const dropExternalFilesOnPlaylist = useCallback(
    async (items: AudioImportItem[], trackId?: number, startTick?: number) => {
      const res = await importAudioFiles(items);
      if (res.assets.length > 0) {
        placeSamplesOnPlaylist(res.assets, trackId, startTick);
      }
    },
    [importAudioFiles, placeSamplesOnPlaylist]
  );

  // Pattern, Channel & Playlist Track management actions
  const deleteChannel = useCallback(
    (channelId: number) => {
      const curr = projectRef.current;
      if (curr.channels.length <= 1) {
        showToast('Project must keep at least one channel', 'error');
        return;
      }
      const target = curr.channels.find((c) => c.id === channelId);
      const remaining = curr.channels.filter((c) => c.id !== channelId);
      commitProject((prev) => ({
        ...prev,
        channels: prev.channels.filter((c) => c.id !== channelId),
        patterns: prev.patterns.map((pat) => {
          if (!(channelId in pat.notes)) return pat;
          const nextNotes = { ...pat.notes };
          delete nextNotes[channelId];
          return { ...pat, notes: nextNotes };
        }),
      }));
      if (selectedChannelId === channelId && remaining[0]) {
        setSelectedChannelId(remaining[0].id);
      }
      if (editingChannelId === channelId) {
        setEditingChannelId(null);
      }
      showToast(`Deleted "${target?.name ?? 'Channel'}"`, 'info');
    },
    [commitProject, editingChannelId, selectedChannelId, showToast]
  );

  const deletePattern = useCallback(
    (patternId: number) => {
      const curr = projectRef.current;
      if (curr.patterns.length <= 1) {
        showToast('Project must keep at least one pattern', 'error');
        return;
      }
      const idx = curr.patterns.findIndex((p) => p.id === patternId);
      const target = curr.patterns[idx];
      const remaining = curr.patterns.filter((p) => p.id !== patternId);
      const fallbackId = remaining[Math.max(0, Math.min(idx, remaining.length - 1))]?.id ?? remaining[0].id;

      commitProject((prev) => ({
        ...prev,
        patterns: prev.patterns.filter((p) => p.id !== patternId),
        currentPatternId: prev.currentPatternId === patternId ? fallbackId : prev.currentPatternId,
        variationPair: {
          a: prev.variationPair?.a === patternId ? null : (prev.variationPair?.a ?? null),
          b: prev.variationPair?.b === patternId ? null : (prev.variationPair?.b ?? null),
        },
        song: {
          ...prev.song,
          clips: prev.song.clips.filter(
            (c) => !(c.type === 'pattern' && c.patternId === patternId)
          ),
        },
      }));
      showToast(`Deleted "${target?.name ?? 'Pattern'}"`, 'info');
    },
    [commitProject, showToast]
  );

  const renamePattern = useCallback(
    (patternId: number, name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      commitProject((prev) => ({
        ...prev,
        patterns: prev.patterns.map((p) => (p.id === patternId ? { ...p, name: trimmed } : p)),
      }));
    },
    [commitProject]
  );

  const addPlaylistTrack = useCallback(
    (name?: string) => {
      const newId = projectRef.current.nextId;
      const count = projectRef.current.song.tracks.length + 1;
      const label = name?.trim() || `Track ${count}`;
      commitProject((prev) => ({
        ...prev,
        nextId: prev.nextId + 1,
        song: {
          ...prev.song,
          tracks: [
            ...prev.song.tracks,
            {
              id: newId,
              name: label,
              muted: false,
              solo: false,
              color: (count - 1) % 8,
            },
          ],
        },
      }));
      setSelectedPlaylistTrackId(newId);
      showToast(`Added "${label}"`);
    },
    [commitProject, showToast]
  );

  const renamePlaylistTrack = useCallback(
    (trackId: number, name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      commitProject((prev) => ({
        ...prev,
        song: {
          ...prev.song,
          tracks: prev.song.tracks.map((tr) => (tr.id === trackId ? { ...tr, name: trimmed } : tr)),
        },
      }));
    },
    [commitProject]
  );

  const recolorPlaylistTrack = useCallback(
    (trackId: number, color: number) => {
      commitProject((prev) => ({
        ...prev,
        song: {
          ...prev.song,
          tracks: prev.song.tracks.map((tr) => (tr.id === trackId ? { ...tr, color } : tr)),
        },
      }));
    },
    [commitProject]
  );

  const setPlaylistTrackMixerTrack = useCallback(
    (trackId: number, mixerTrack: number) => {
      const safe = Math.max(0, Math.min(24, Math.round(mixerTrack)));
      commitProject((prev) => ({
        ...prev,
        song: {
          ...prev.song,
          tracks: prev.song.tracks.map((tr) =>
            tr.id === trackId ? { ...tr, mixerTrack: safe } : tr
          ),
        },
      }));
    },
    [commitProject]
  );

  const setAudioClipMixerTrack = useCallback(
    (clipId: number, mixerTrack: number | undefined) => {
      commitProject((prev) => ({
        ...prev,
        song: {
          ...prev.song,
          clips: prev.song.clips.map((c) => {
            if (c.id !== clipId || c.type !== 'audio') return c;
            if (mixerTrack === undefined) {
              const { mixerTrack: _removed, ...rest } = c;
              return rest;
            }
            return { ...c, mixerTrack: Math.max(0, Math.min(24, Math.round(mixerTrack))) };
          }),
        },
      }));
    },
    [commitProject]
  );

  const movePlaylistTrack = useCallback(
    (trackId: number, dir: -1 | 1) => {
      commitProject((prev) => {
        const idx = prev.song.tracks.findIndex((tr) => tr.id === trackId);
        const target = idx + dir;
        if (idx < 0 || target < 0 || target >= prev.song.tracks.length) return prev;
        const copy = [...prev.song.tracks];
        const [item] = copy.splice(idx, 1);
        copy.splice(target, 0, item);
        return { ...prev, song: { ...prev.song, tracks: copy } };
      });
    },
    [commitProject]
  );

  const reorderPlaylistTrack = useCallback(
    (fromTrackId: number, toTrackId: number) => {
      if (fromTrackId === toTrackId) return;
      commitProject((prev) => {
        const fromIdx = prev.song.tracks.findIndex((tr) => tr.id === fromTrackId);
        const toIdx = prev.song.tracks.findIndex((tr) => tr.id === toTrackId);
        if (fromIdx < 0 || toIdx < 0) return prev;
        const copy = [...prev.song.tracks];
        const [item] = copy.splice(fromIdx, 1);
        copy.splice(toIdx, 0, item);
        return { ...prev, song: { ...prev.song, tracks: copy } };
      });
    },
    [commitProject]
  );

  const deletePlaylistTrack = useCallback(
    (trackId: number) => {
      const curr = projectRef.current;
      if (curr.song.tracks.length <= 1) {
        showToast('Playlist must keep at least one track', 'error');
        return;
      }
      const target = curr.song.tracks.find((tr) => tr.id === trackId);
      const remaining = curr.song.tracks.filter((tr) => tr.id !== trackId);
      commitProject((prev) => ({
        ...prev,
        song: {
          ...prev.song,
          tracks: prev.song.tracks.filter((tr) => tr.id !== trackId),
          clips: prev.song.clips.filter((c) => c.trackId !== trackId),
        },
      }));
      if (selectedPlaylistTrackId === trackId && remaining[0]) {
        setSelectedPlaylistTrackId(remaining[0].id);
      }
      showToast(`Deleted "${target?.name ?? 'Track'}"`, 'info');
    },
    [commitProject, selectedPlaylistTrackId, showToast]
  );

  const duplicatePlaylistClip = useCallback(
    (clipId: number): number | null => {
      const curr = projectRef.current;
      const clip = curr.song.clips.find((c) => c.id === clipId);
      if (!clip) return null;
      const newId = curr.nextId;
      const clone: Clip = JSON.parse(JSON.stringify(clip));
      clone.id = newId;
      clone.startTick = clip.startTick + clip.lengthTicks;

      commitProject((prev) => ({
        ...prev,
        nextId: prev.nextId + 1,
        song: {
          ...prev.song,
          clips: [...prev.song.clips, clone],
        },
      }));
      showToast('Duplicated clip');
      return newId;
    },
    [commitProject, showToast]
  );

  // Project Load / Save / Presets
  const loadPreset = useCallback(
    (preset: 'demo' | 'khmer' | 'empty') => {
      stopPlayback();
      const next =
        preset === 'demo'
          ? createDemoProject()
          : preset === 'khmer'
            ? createKhmerGrooveProject()
            : createEmptyProject();
      audioEngine.syncProject(next, true);
      commitProject(next);
      setSelectedChannelId(next.channels[0]?.id ?? 1);
      setSelectedPlaylistTrackId(next.song.tracks[0]?.id ?? 1);
      setSelectedMixerTrack(1);
      setEditingChannelId(null);
      showToast(`Loaded "${next.name}"`);
    },
    [commitProject, showToast, stopPlayback]
  );

  const exportJbeatFile = useCallback(async () => {
    try {
      const proj = projectRef.current;
      // Collect every sample ID referenced in samples, sampler channels, and audio clips
      const neededIds = new Set<string>(proj.samples.map((s) => s.id));
      for (const ch of proj.channels) {
        if (ch.instrument.type === 'sampler' && ch.instrument.sampleId) {
          neededIds.add(ch.instrument.sampleId);
        }
      }
      for (const clip of proj.song.clips) {
        if (clip.type === 'audio' && clip.sampleId) {
          neededIds.add(clip.sampleId);
        }
      }

      const embeddedSamples: Record<string, string> = {};
      for (const id of neededIds) {
        try {
          let rawBuf = await loadSampleBufferFromDb(id);
          if (!rawBuf) {
            const decoded = audioEngine.getSampleBuffer(id);
            if (decoded) {
              const wavBlob = encodeAudioBufferToWav(decoded, 16, false);
              rawBuf = await wavBlob.arrayBuffer();
            }
          }
          if (rawBuf && rawBuf.byteLength > 0) {
            embeddedSamples[id] = arrayBufferToBase64(rawBuf);
          }
        } catch {
          // Skip individual sample encoding failure so export still succeeds
        }
      }

      const json = serializeJbeatWithSamples(proj, embeddedSamples);
      const blob = new Blob([json], { type: 'application/json' });
      const safeName = proj.name.replace(/[^a-z0-9-_]+/gi, '_').toLowerCase() || 'jeang_beat';
      const fileName = `${safeName}.jbeat`;
      const result = await saveOrShareFile(blob, fileName);

      if (!result.cancelled) {
        const embeddedCount = Object.keys(embeddedSamples).length;
        showToast(
          embeddedCount > 0
            ? `Exported ${fileName} (${embeddedCount} embedded audio sample${embeddedCount > 1 ? 's' : ''})`
            : `Exported ${fileName}`
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to export .jbeat', 'error');
    }
  }, [showToast]);

  const importJbeatFile = useCallback(
    async (file: File) => {
      try {
        const { project: parsed, embeddedAudio, zipFilesByName } = await parseJbeatFile(file);
        stopPlayback();

        // Build lookup of already-loaded in-memory sample buffers by normalized name
        const inMemoryByName = new Map<string, AudioBuffer>();
        for (const existing of projectRef.current.samples) {
          const buf = audioEngine.getSampleBuffer(existing.id);
          if (buf) {
            const key = normalizeSampleLookupKey(existing.name);
            if (key) inMemoryByName.set(key, buf);
          }
        }

        // Hydrate every sample in the imported project (embedded Base64 -> ZIP -> IndexedDB ID -> IndexedDB name -> in-memory name)
        const hydratedSamples: SampleAsset[] = [];
        let hydratedCount = 0;

        for (const sample of parsed.samples) {
          let nextSample = sample;
          const idKey = sample.id;
          const nameKey = normalizeSampleLookupKey(sample.name);
          const idStemKey = normalizeSampleLookupKey(sample.id);

          let rawBytes: ArrayBuffer | null =
            embeddedAudio.get(idKey) ??
            embeddedAudio.get(nameKey) ??
            embeddedAudio.get(idStemKey) ??
            zipFilesByName.get(nameKey) ??
            zipFilesByName.get(idStemKey) ??
            null;

          if (!rawBytes && !audioEngine.hasSampleBuffer(idKey)) {
            rawBytes = await loadSampleBufferFromDb(idKey);
          }
          if (!rawBytes && !audioEngine.hasSampleBuffer(idKey) && nameKey) {
            rawBytes = await findSampleBufferByNameInDb(sample.name);
          }

          if (rawBytes) {
            try {
              const decoded = await audioEngine.decodeAndRegisterSample(idKey, rawBytes);
              await saveSampleBufferToDb(idKey, rawBytes, sample.name);
              nextSample = {
                ...sample,
                durationSec: decoded.duration,
                sampleRate: decoded.sampleRate,
                peaks: extractPeaksFromAudioBuffer(decoded, 48),
              };
              hydratedCount++;
            } catch {
              // Corrupted audio entry; keep project load alive
            }
          } else if (audioEngine.hasSampleBuffer(idKey)) {
            hydratedCount++;
          } else if (nameKey && inMemoryByName.has(nameKey)) {
            const memBuf = inMemoryByName.get(nameKey)!;
            audioEngine.registerSampleBuffer(idKey, memBuf);
            nextSample = {
              ...sample,
              durationSec: memBuf.duration,
              sampleRate: memBuf.sampleRate,
              peaks: extractPeaksFromAudioBuffer(memBuf, 48),
            };
            hydratedCount++;
          }

          hydratedSamples.push(nextSample);
        }

        const hydratedProject: Project = {
          ...parsed,
          samples: hydratedSamples,
        };

        // Check whether any active Sampler channels or Playlist Audio Clips are still missing audio buffers
        const usedSampleIds = new Set<string>();
        for (const ch of hydratedProject.channels) {
          if (ch.instrument.type === 'sampler' && ch.instrument.sampleId) {
            usedSampleIds.add(ch.instrument.sampleId);
          }
        }
        for (const clip of hydratedProject.song.clips) {
          if (clip.type === 'audio' && clip.sampleId) {
            usedSampleIds.add(clip.sampleId);
          }
        }
        const missingCount = Array.from(usedSampleIds).filter(
          (id) => !audioEngine.hasSampleBuffer(id)
        ).length;

        // Force full mixer graph rebuild for the newly opened project
        audioEngine.syncProject(hydratedProject, true);
        commitProject(hydratedProject);
        setSelectedChannelId(hydratedProject.channels[0]?.id ?? 1);
        setSelectedPlaylistTrackId(hydratedProject.song.tracks[0]?.id ?? 1);
        setSelectedMixerTrack(1);
        setEditingChannelId(null);

        if (missingCount > 0) {
          showToast(
            `Opened "${hydratedProject.name}" — ${missingCount} custom sample${
              missingCount > 1 ? 's' : ''
            } missing audio. Import the Sound Pack folder to auto-relink.`,
            'error'
          );
        } else if (hydratedCount > 0) {
          showToast(
            `Opened "${hydratedProject.name}" (${hydratedCount} audio sample${
              hydratedCount > 1 ? 's' : ''
            } ready)`
          );
        } else {
          showToast(`Opened "${hydratedProject.name}" (.jbeat)`);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Invalid .jbeat file', 'error');
      }
    },
    [commitProject, showToast, stopPlayback]
  );

  // Global keyboard shortcuts (Space = Play/Stop, Ctrl/Cmd+Z = Undo, Ctrl/Cmd+Shift+Z = Redo)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [redo, togglePlay, undo]);

  return {
    project,
    commitProject,
    undo,
    redo,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    activeView,
    setActiveView,
    selectedChannelId,
    setSelectedChannelId,
    selectedPlaylistTrackId,
    setSelectedPlaylistTrackId,
    selectedMixerTrack,
    setSelectedMixerTrack,
    editingChannelId,
    setEditingChannelId,
    isPlaying,
    isRecording,
    countInBeat,
    playMode,
    setPlayMode,
    metronome,
    setMetronome: setMetronomeState,
    metronomeVolume,
    setMetronomeVolume,
    playheadTick,
    togglePlay,
    pausePlayback,
    stopPlayback,
    seekTo,
    toggleRecord,
    recordLiveHit,
    browserOpen,
    setBrowserOpen,
    performPadsOpen,
    setPerformPadsOpen,
    exportModalOpen,
    setExportModalOpen,
    quickStartOpen,
    setQuickStartOpen,
    dismissQuickStart,
    favorites,
    toggleFavorite,
    importProgress,
    importAudioFiles,
    removeSoundPack,
    removeSample,
    handleDropSoundOnChannelRack,
    handleDropSoundOnMixerTrack,
    handleDropSoundOnPlaylist,
    dropFolderSamplesOnPlaylist,
    dropExternalFilesOnPlaylist,
    deleteChannel,
    deletePattern,
    renamePattern,
    addPlaylistTrack,
    renamePlaylistTrack,
    recolorPlaylistTrack,
    setPlaylistTrackMixerTrack,
    setAudioClipMixerTrack,
    movePlaylistTrack,
    reorderPlaylistTrack,
    deletePlaylistTrack,
    duplicatePlaylistClip,
    loadPreset,
    exportJbeatFile,
    importJbeatFile,
    toast,
    showToast,
  };
}

export type StudioStore = ReturnType<typeof useStudioStore>;
