/**
 * Recursive OS drag-and-drop file & folder extraction (for Sound Browser and Playlist).
 */

export interface DroppedAudioFile {
  file: File;
  relativePath?: string;
}

interface WebkitEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath?: string;
  file?: (success: (f: File) => void, error?: () => void) => void;
  createReader?: () => {
    readEntries: (
      success: (entries: WebkitEntryLike[]) => void,
      error?: () => void
    ) => void;
  };
}

async function readEntryRecursively(
  entry: WebkitEntryLike,
  parentPath = ''
): Promise<DroppedAudioFile[]> {
  if (entry.isFile && entry.file) {
    return new Promise<DroppedAudioFile[]>((resolve) => {
      entry.file!(
        (file) => {
          const rel = parentPath ? `${parentPath}/${file.name}` : file.name;
          resolve([{ file, relativePath: rel }]);
        },
        () => resolve([])
      );
    });
  }

  if (entry.isDirectory && entry.createReader) {
    const dirPath = parentPath ? `${parentPath}/${entry.name}` : entry.name;
    const reader = entry.createReader();
    const collected: WebkitEntryLike[] = [];

    const readBatch = (): Promise<WebkitEntryLike[]> =>
      new Promise((resolve) => {
        reader.readEntries(
          (entries) => resolve(entries),
          () => resolve([])
        );
      });

    while (true) {
      const batch = await readBatch();
      if (batch.length === 0) break;
      collected.push(...batch);
    }

    const nested: DroppedAudioFile[] = [];
    for (const child of collected) {
      const childItems = await readEntryRecursively(child, dirPath);
      nested.push(...childItems);
    }
    return nested;
  }

  return [];
}

export async function extractDroppedAudioItems(
  dataTransfer: DataTransfer
): Promise<DroppedAudioFile[]> {
  const items = Array.from(dataTransfer.items ?? []);
  const entries: WebkitEntryLike[] = [];

  for (const item of items) {
    const getEntry = (
      item as DataTransferItem & { webkitGetAsEntry?: () => WebkitEntryLike | null }
    ).webkitGetAsEntry;
    if (typeof getEntry === 'function') {
      const entry = getEntry.call(item);
      if (entry) entries.push(entry);
    }
  }

  if (entries.length > 0) {
    const out: DroppedAudioFile[] = [];
    for (const entry of entries) {
      const list = await readEntryRecursively(entry, '');
      out.push(...list);
    }
    return out;
  }

  return Array.from(dataTransfer.files ?? []).map((file) => ({
    file,
    relativePath:
      (file as File & { webkitRelativePath?: string }).webkitRelativePath || undefined,
  }));
}
