import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { blobToBase64Chunks } from './sampleDb';

export interface SaveFileResult {
  mode: 'native' | 'web';
  cancelled?: boolean;
}

/**
 * Platform-aware file export utility:
 * - On Android APK (Capacitor native runtime): writes to Capacitor Cache and invokes Android's
 *   native Share / Save sheet (since HTML5 blob anchor downloads are ignored in Android WebView).
 * - On desktop/mobile web browsers: triggers a standard Blob anchor download.
 */
export async function saveOrShareFile(blob: Blob, fileName: string): Promise<SaveFileResult> {
  if (Capacitor.isNativePlatform()) {
    let isFirstChunk = true;
    for await (const data of blobToBase64Chunks(blob)) {
      if (isFirstChunk) {
        await Filesystem.writeFile({
          path: fileName,
          data,
          directory: Directory.Cache,
        });
        isFirstChunk = false;
      } else {
        await Filesystem.appendFile({
          path: fileName,
          data,
          directory: Directory.Cache,
        });
      }
    }

    const { uri } = await Filesystem.getUri({
      path: fileName,
      directory: Directory.Cache,
    });

    try {
      await Share.share({
        title: fileName,
        url: uri,
        dialogTitle: `Save or Share ${fileName}`,
      });
      return { mode: 'native', cancelled: false };
    } catch (err) {
      const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
      if (msg.includes('cancel')) {
        return { mode: 'native', cancelled: true };
      }
      throw err;
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  return { mode: 'web' };
}
