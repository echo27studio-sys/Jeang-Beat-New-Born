/**
 * IndexedDB audio sample persistence + waveform peak extractor + 16/24-bit WAV encoder.
 */

const DB_NAME = 'jeang_beat_samples_v3';
const DB_VERSION = 2;
const STORE_NAME = 'audio_files';
const NAME_INDEX_STORE = 'audio_name_index';

function normalizeNameKey(name: string): string {
  return name.replace(/\\/g, '/').split('/').pop()!.replace(/\.[^.]+$/, '').trim().toLowerCase();
}

function openSampleDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
      if (!db.objectStoreNames.contains(NAME_INDEX_STORE)) {
        db.createObjectStore(NAME_INDEX_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveSampleBufferToDb(
  id: string,
  data: ArrayBuffer,
  sampleName?: string
): Promise<void> {
  try {
    const db = await openSampleDb();
    const stores = db.objectStoreNames.contains(NAME_INDEX_STORE)
      ? [STORE_NAME, NAME_INDEX_STORE]
      : [STORE_NAME];
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(stores, 'readwrite');
      tx.objectStore(STORE_NAME).put(data.slice(0), id);
      if (sampleName && db.objectStoreNames.contains(NAME_INDEX_STORE)) {
        const key = normalizeNameKey(sampleName);
        if (key) {
          tx.objectStore(NAME_INDEX_STORE).put(id, key);
        }
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal in private browsing
  }
}

export async function loadSampleBufferFromDb(id: string): Promise<ArrayBuffer | null> {
  try {
    const db = await openSampleDb();
    return await new Promise<ArrayBuffer | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => resolve((req.result as ArrayBuffer | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function findSampleBufferByNameInDb(sampleName: string): Promise<ArrayBuffer | null> {
  const key = normalizeNameKey(sampleName);
  if (!key) return null;
  try {
    const db = await openSampleDb();
    if (!db.objectStoreNames.contains(NAME_INDEX_STORE)) return null;
    const mappedId = await new Promise<string | null>((resolve, reject) => {
      const tx = db.transaction(NAME_INDEX_STORE, 'readonly');
      const req = tx.objectStore(NAME_INDEX_STORE).get(key);
      req.onsuccess = () => resolve((req.result as string | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
    if (!mappedId) return null;
    return await loadSampleBufferFromDb(mappedId);
  } catch {
    return null;
  }
}

export async function deleteSampleBuffersFromDb(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  try {
    const db = await openSampleDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const id of ids) {
        store.delete(id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal in private browsing
  }
}

export function extractPeaksFromAudioBuffer(buffer: AudioBuffer, buckets = 64): number[] {
  const data = buffer.getChannelData(0);
  const blockSize = Math.max(1, Math.floor(data.length / buckets));
  const peaks: number[] = [];
  let globalMax = 0.0001;
  for (let i = 0; i < buckets; i++) {
    const start = i * blockSize;
    const end = Math.min(data.length, start + blockSize);
    let peak = 0;
    for (let j = start; j < end; j += Math.max(1, Math.floor((end - start) / 64))) {
      const v = Math.abs(data[j]);
      if (v > peak) peak = v;
    }
    peaks.push(peak);
    if (peak > globalMax) globalMax = peak;
  }
  return peaks.map((p) => Math.max(0.04, p / globalMax));
}

export function parseFileBpmAndKey(filename: string): { bpm?: number; key?: string } {
  const bpmMatch = filename.match(/\b(\d{2,3})\s*bpm\b/i);
  const keyMatch = filename.match(/(?:^|[_\-\s])([A-G][#b]?\s?(?:maj|min|m)?)(?:[_\-\s.]|$)/i);
  const bpm = bpmMatch ? Number(bpmMatch[1]) : undefined;
  return {
    bpm: bpm && bpm >= 50 && bpm <= 220 ? bpm : undefined,
    key: keyMatch ? keyMatch[1].trim() : undefined,
  };
}

/**
 * Encodes an AudioBuffer to a downloadable Stereo PCM WAV Blob (16-bit or 24-bit).
 */
export function encodeAudioBufferToWav(
  buffer: AudioBuffer,
  bitDepth: 16 | 24 = 16,
  normalize = false
): Blob {
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const sampleRate = buffer.sampleRate;
  const length = buffer.length;
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const dataByteLength = length * blockAlign;

  const ch0 = buffer.getChannelData(0);
  const ch1 = numChannels > 1 ? buffer.getChannelData(1) : ch0;

  let gain = 1;
  if (normalize) {
    let maxAbs = 0;
    for (let i = 0; i < length; i++) {
      const a = Math.abs(ch0[i]);
      const b = Math.abs(ch1[i]);
      if (a > maxAbs) maxAbs = a;
      if (b > maxAbs) maxAbs = b;
    }
    if (maxAbs > 0.0001) {
      gain = 0.96 / maxAbs;
    }
  }

  const arrayBuffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(arrayBuffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeStr(36, 'data');
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  for (let i = 0; i < length; i++) {
    const samples = numChannels === 2 ? [ch0[i] * gain, ch1[i] * gain] : [ch0[i] * gain];
    for (let c = 0; c < samples.length; c++) {
      const s = Math.max(-1, Math.min(1, samples[c]));
      if (bitDepth === 16) {
        view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        offset += 2;
      } else {
        const val = Math.round(s < 0 ? s * 0x800000 : s * 0x7fffff);
        view.setUint8(offset, val & 0xff);
        view.setUint8(offset + 1, (val >> 8) & 0xff);
        view.setUint8(offset + 2, (val >> 16) & 0xff);
        offset += 3;
      }
    }
  }

  return new Blob([arrayBuffer], { type: 'audio/wav' });
}

/**
 * Stack-safe chunked ArrayBuffer -> Base64 encoder for embedding audio inside .jbeat files.
 */
export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    let bin = '';
    for (let j = 0; j < sub.length; j++) {
      bin += String.fromCharCode(sub[j]);
    }
    chunks.push(bin);
  }
  return btoa(chunks.join(''));
}

export const BASE64_BLOB_CHUNK_BYTES = 768 * 1024;

/** Encode a Blob in bounded Base64 chunks; non-final chunks omit padding so they can be concatenated. */
export async function* blobToBase64Chunks(
  blob: Blob,
  chunkBytes = BASE64_BLOB_CHUNK_BYTES
): AsyncGenerator<string> {
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 3 || chunkBytes % 3 !== 0) {
    throw new RangeError('Base64 chunk size must be a positive multiple of 3');
  }
  if (blob.size === 0) {
    yield '';
    return;
  }

  for (let offset = 0; offset < blob.size; offset += chunkBytes) {
    const end = Math.min(blob.size, offset + chunkBytes);
    const encoded = arrayBufferToBase64(await blob.slice(offset, end).arrayBuffer());
    yield end < blob.size ? encoded.replace(/=+$/, '') : encoded;
  }
}

/**
 * Base64 -> ArrayBuffer decoder for hydrating embedded .jbeat audio samples.
 */
export function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const cleaned = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const binary = atob(cleaned.trim());
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}
