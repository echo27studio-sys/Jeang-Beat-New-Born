import type { Instrument } from './types';

/** Map touch position to a playable MIDI velocity; the top/bottom 20% are the soft/loud zones. */
export function mapPadVelocityFromY(
  clientY: number,
  top: number,
  height: number,
  fullVelocity = false
): number {
  if (fullVelocity) return 127;
  if (!Number.isFinite(clientY) || !Number.isFinite(top) || !Number.isFinite(height) || height <= 0) {
    return 84;
  }

  const position = Math.max(0, Math.min(1, (clientY - top) / height));
  if (position <= 0.2) return 40;
  if (position >= 0.8) return 127;
  return Math.round(40 + ((position - 0.2) / 0.6) * 87);
}

export function getPadGlideOptions(instrumentType: Instrument['type']): {
  autoGlide: boolean;
  slide: boolean;
} {
  const enabled = instrumentType === 'bass808';
  return { autoGlide: enabled, slide: enabled };
}
