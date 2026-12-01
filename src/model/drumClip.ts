import type { Instrument } from './types';

/** Stable project-persisted key for an exact synthesized drum configuration. */
export function drumInstrumentCacheKey(instrument: Instrument): string | null {
  if (instrument.type !== 'drum') return null;
  return `builtin-drum-v1:${instrument.sound}:${instrument.tune}:${instrument.decay}:${instrument.chokeGroup}`;
}

/** Reversible URL encoding prevents distinct signed configurations from sharing an audio DB key. */
export function drumSampleCacheId(instrument: Instrument): string | null {
  const key = drumInstrumentCacheKey(instrument);
  return key ? `smp_${encodeURIComponent(key)}` : null;
}

/** Built-in drum hits become reusable audio samples; other built-ins remain pattern clips. */
export function shouldRenderDrumDropAsAudio(instrument: Instrument, sampleId?: string): boolean {
  return instrument.type === 'drum' && !sampleId;
}
