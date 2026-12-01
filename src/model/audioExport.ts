import { Channel, FADER_UNITY, Project, TICKS_PER_BEAT, patternLengthTicks, songLengthTicks } from './types';
import { BASE64_BLOB_CHUNK_BYTES } from './sampleDb';

export type RenderScope = 'PAT' | 'SONG' | 'LOOP';
export type AudioFormat = 'WAV' | 'MP3';

/** Build a channel-isolated song while keeping its routing/effects and excluding Playlist audio clips. */
export function createChannelStemProject(project: Project, channelId: number): Project {
  const channel = project.channels.find((item) => item.id === channelId);
  if (!channel) throw new Error(`Channel ${channelId} no longer exists`);

  const targetTrack = channel.mixerTrack;
  return {
    ...project,
    channels: project.channels.map((item) => ({
      ...item,
      muted: item.id !== channelId,
      solo: false,
      volume: item.id === channelId ? 1 : item.volume,
    })),
    mixer: {
      ...project.mixer,
      tracks: project.mixer.tracks.map((track) => ({
        ...track,
        ...(targetTrack > 0 && track.index === targetTrack ? { volume: FADER_UNITY } : {}),
      })),
    },
    song: {
      ...project.song,
      clips: project.song.clips.filter((clip) => {
        if (clip.type === 'audio') return false;
        if (clip.type !== 'automation') return true;
        if (clip.target.type === 'channel_volume' && clip.target.channelId === channelId) return false;
        return !(
          clip.target.type === 'mixer_volume' &&
          clip.target.track === targetTrack &&
          targetTrack > 0
        );
      }),
    },
  };
}

export function estimateRenderDurationSec(project: Project, scope: RenderScope): number {
  const pattern = project.patterns.find((item) => item.id === project.currentPatternId) ?? project.patterns[0];
  const startTick =
    scope === 'LOOP' && project.song.loopStart >= 0 && project.song.loopEnd > project.song.loopStart
      ? project.song.loopStart
      : 0;
  const endTick =
    scope === 'PAT'
      ? (pattern ? patternLengthTicks(pattern) : 384)
      : scope === 'LOOP' && project.song.loopStart >= 0 && project.song.loopEnd > project.song.loopStart
        ? project.song.loopEnd
        : songLengthTicks(project.song);
  const seconds = ((endTick - startTick) * 60) / Math.max(10, project.tempo) / TICKS_PER_BEAT + 1.6;
  return Math.max(0.5, seconds);
}

export function estimateStemPackBytes(
  channelCount: number,
  durationSec: number,
  format: AudioFormat,
  bitDepth: 16 | 24
): number {
  const bytesPerSecond = format === 'MP3' ? 40_000 : 44_100 * 2 * (bitDepth / 8);
  return Math.max(0, Math.ceil(channelCount * durationSec * bytesPerSecond));
}

/** Estimate peak browser/native memory while rendering and handing off an export. */
export function estimateExportPeakMemoryBytes(
  channelCount: number,
  durationSec: number,
  format: AudioFormat,
  bitDepth: 16 | 24,
  mode: 'MIX' | 'STEMS'
): number {
  const safeChannelCount = Math.max(0, Math.floor(Number.isFinite(channelCount) ? channelCount : 0));
  const safeDurationSec = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
  const bytesPerOutputSecond = format === 'MP3' ? 40_000 : 44_100 * 2 * (bitDepth / 8);
  const wavBitDepth = format === 'MP3' ? 16 : bitDepth;
  const wavBytesPerSecond = 44_100 * 2 * (wavBitDepth / 8);
  const packedOutputBytes = Math.ceil(safeChannelCount * safeDurationSec * bytesPerOutputSecond);
  const currentOutputBytes = Math.ceil(safeDurationSec * bytesPerOutputSecond);
  const offlineBufferBytes = Math.ceil(safeDurationSec * 44_100 * 2 * Float32Array.BYTES_PER_ELEMENT);
  const wavBytes = Math.ceil(safeDurationSec * wavBytesPerSecond);
  const mp3InputCopies = format === 'MP3' ? 2 : 0;

  const renderPeak =
    (mode === 'STEMS' ? packedOutputBytes : 0) +
    offlineBufferBytes +
    wavBytes * (format === 'MP3' ? mp3InputCopies : 1) +
    (format === 'MP3' ? currentOutputBytes : 0);
  const mp3SourceWav = format === 'MP3' ? wavBytes : 0;
  // JSZip can retain source stems, output chunks, concatenated bytes, and the resulting Blob at once.
  const filePackagingPeak = mode === 'STEMS' ? packedOutputBytes * 4 : currentOutputBytes;
  // Native exports transfer bounded Base64 chunks; reserve 16 chunks for string/bridge copies.
  const handoffPeak =
    filePackagingPeak + mp3SourceWav + BASE64_BLOB_CHUNK_BYTES * 16;
  return Math.ceil(Math.max(renderPeak, handoffPeak));
}

/** Convert the app's PCM WAV output into stereo/mono MPEG Layer III at the requested bitrate. */
export async function encodeWavBlobToMp3(
  wavBlob: Blob,
  bitrateKbps = 320,
  signal?: AbortSignal
): Promise<Blob> {
  throwIfAborted(signal);
  const { Mp3Encoder } = await import('@breezystack/lamejs');
  const buffer = await wavBlob.arrayBuffer();
  const view = new DataView(buffer);
  if (view.byteLength < 44 || readFourCc(view, 0) !== 'RIFF' || readFourCc(view, 8) !== 'WAVE') {
    throw new Error('Invalid PCM WAV data');
  }

  let format = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitDepth = 0;
  let dataOffset = -1;
  let dataLength = 0;
  for (let offset = 12; offset + 8 <= view.byteLength; ) {
    const id = readFourCc(view, offset);
    const length = view.getUint32(offset + 4, true);
    const payload = offset + 8;
    if (payload + length > view.byteLength) throw new Error('Corrupt PCM WAV chunk');
    if (id === 'fmt ') {
      format = view.getUint16(payload, true);
      channels = view.getUint16(payload + 2, true);
      sampleRate = view.getUint32(payload + 4, true);
      bitDepth = view.getUint16(payload + 14, true);
    } else if (id === 'data') {
      dataOffset = payload;
      dataLength = length;
      break;
    }
    offset = payload + length + (length % 2);
  }
  if (format !== 1 || (channels !== 1 && channels !== 2) || !sampleRate || dataOffset < 0 || (bitDepth !== 16 && bitDepth !== 24)) {
    throw new Error('MP3 export requires 16-bit or 24-bit PCM WAV audio');
  }

  const frameCount = Math.floor(dataLength / (channels * (bitDepth / 8)));
  const encoder = new Mp3Encoder(2, sampleRate, bitrateKbps);
  const parts: ArrayBuffer[] = [];
  const samplesPerFrame = 1152;
  for (let start = 0; start < frameCount; start += samplesPerFrame) {
    throwIfAborted(signal);
    const count = Math.min(samplesPerFrame, frameCount - start);
    const left = new Int16Array(count);
    const right = new Int16Array(count);
    for (let i = 0; i < count; i++) {
      const frame = start + i;
      const leftValue = readPcmSample(view, dataOffset, frame, 0, channels, bitDepth);
      const rightValue = channels === 2
        ? readPcmSample(view, dataOffset, frame, 1, channels, bitDepth)
        : leftValue;
      left[i] = leftValue;
      right[i] = rightValue;
    }
    const encoded = encoder.encodeBuffer(left, right);
    if (encoded.length) parts.push(copyBytes(encoded));
    if (start > 0 && start % (samplesPerFrame * 24) === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
  const flushed = encoder.flush();
  if (flushed.length) parts.push(copyBytes(flushed));
  return new Blob(parts, { type: 'audio/mpeg' });
}

function readFourCc(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3)
  );
}

function readPcmSample(
  view: DataView,
  dataOffset: number,
  frame: number,
  channel: number,
  channelCount: number,
  bitDepth: number
): number {
  const bytesPerSample = bitDepth / 8;
  const offset = dataOffset + (frame * channelCount + channel) * bytesPerSample;
  if (bitDepth === 16) return view.getInt16(offset, true);
  let value = view.getUint8(offset) | (view.getUint8(offset + 1) << 8) | (view.getUint8(offset + 2) << 16);
  if (value & 0x800000) value |= 0xff000000;
  const normalized = value / 0x800000;
  return Math.max(-32768, Math.min(32767, Math.round(normalized * 32767)));
}

function copyBytes(bytes: ArrayLike<number>): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) copy[i] = bytes[i];
  return copy.buffer;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Audio export cancelled', 'AbortError');
}
