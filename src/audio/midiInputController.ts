import { Channel } from '../model/types';
import { ActiveVoiceHandle } from './drumSynth';

export type MidiInputStatus =
  | 'idle'
  | 'requesting'
  | 'connected'
  | 'no-inputs'
  | 'unsupported'
  | 'denied'
  | 'error';

export interface MidiInputState {
  status: MidiInputStatus;
  inputNames: string[];
}

export interface MidiNoteMessage {
  kind: 'noteOn' | 'noteOff';
  channel: number;
  pitch: number;
  velocity: number;
}

export interface MidiMessageEventLike {
  data: ArrayLike<number>;
}

export interface MidiInputPortLike {
  id: string;
  name?: string | null;
  state?: string;
  onmidimessage: ((event: MidiMessageEventLike) => void) | null;
}

export interface MidiAccessLike {
  inputs: { values(): IterableIterator<MidiInputPortLike> };
  onstatechange: ((event: Event) => void) | null;
}

export function decodeMidiNoteMessage(data: ArrayLike<number>): MidiNoteMessage | null {
  if (!data || data.length < 3) return null;
  const status = Number(data[0]) & 0xff;
  const command = status & 0xf0;
  const channel = status & 0x0f;
  const pitch = Number(data[1]) & 0x7f;
  const velocity = Number(data[2]) & 0x7f;

  if (command === 0x90 && velocity > 0) {
    return { kind: 'noteOn', channel, pitch, velocity };
  }
  if (command === 0x80 || (command === 0x90 && velocity === 0)) {
    return { kind: 'noteOff', channel, pitch, velocity };
  }
  return null;
}

interface MidiInputControllerOptions {
  getSelectedChannel: () => Channel | undefined;
  startNote: (channel: Channel, pitch: number, velocity: number) => ActiveVoiceHandle | null;
  releaseNote: (handle: ActiveVoiceHandle) => void;
}

/** Owns a single user-authorized MIDI connection and the note handles it creates. */
export class MidiInputController {
  private access: MidiAccessLike | null = null;
  private inputBindings = new Map<
    string,
    { port: MidiInputPortLike; handler: (event: MidiMessageEventLike) => void }
  >();
  private heldNotes = new Map<string, ActiveVoiceHandle[]>();
  private listeners = new Set<(state: MidiInputState) => void>();
  private generation = 0;
  private state: MidiInputState = { status: 'idle', inputNames: [] };

  constructor(private readonly options: MidiInputControllerOptions) {}

  getState(): MidiInputState {
    return { ...this.state, inputNames: [...this.state.inputNames] };
  }

  subscribe(listener: (state: MidiInputState) => void): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => this.listeners.delete(listener);
  }

  async connect(requestAccess?: () => Promise<MidiAccessLike>): Promise<void> {
    if (!requestAccess) {
      this.updateState({ status: 'unsupported', inputNames: [] });
      return;
    }

    const generation = ++this.generation;
    this.updateState({ status: 'requesting', inputNames: [] });
    try {
      const access = await requestAccess();
      if (generation !== this.generation) {
        access.onstatechange = null;
        return;
      }
      this.access = access;
      access.onstatechange = () => this.syncInputs();
      this.syncInputs();
    } catch (error) {
      if (generation !== this.generation) return;
      const errorName = (error as { name?: string } | null)?.name;
      this.updateState({
        status: errorName === 'NotAllowedError' || errorName === 'SecurityError' ? 'denied' : 'error',
        inputNames: [],
      });
    }
  }

  disconnect(notify = true): void {
    this.generation += 1;
    if (this.access) this.access.onstatechange = null;
    this.access = null;
    this.detachInputs();
    this.releaseAllNotes();
    if (notify) this.updateState({ status: 'idle', inputNames: [] });
  }

  releaseAllNotes(): void {
    for (const handles of this.heldNotes.values()) {
      for (const handle of handles) this.options.releaseNote(handle);
    }
    this.heldNotes.clear();
  }

  private syncInputs(): void {
    if (!this.access) return;
    const inputs = Array.from(this.access.inputs.values()).filter(
      (port) => port.state !== 'disconnected'
    );
    const inputsById = new Map(inputs.map((port) => [port.id, port]));

    for (const [id, binding] of this.inputBindings) {
      const currentPort = inputsById.get(id);
      if (currentPort === binding.port) continue;
      if (binding.port.onmidimessage === binding.handler) binding.port.onmidimessage = null;
      this.inputBindings.delete(id);
      this.releaseNotesFromInput(id);
    }

    for (const port of inputs) {
      if (this.inputBindings.has(port.id)) continue;
      const handler = (event: MidiMessageEventLike) => this.handleMessage(port.id, event.data);
      port.onmidimessage = handler;
      this.inputBindings.set(port.id, { port, handler });
    }

    this.updateState({
      status: inputs.length > 0 ? 'connected' : 'no-inputs',
      inputNames: inputs.map((port) => port.name?.trim() || 'MIDI Input'),
    });
  }

  private detachInputs(): void {
    for (const { port, handler } of this.inputBindings.values()) {
      if (port.onmidimessage === handler) port.onmidimessage = null;
    }
    this.inputBindings.clear();
  }

  private releaseNotesFromInput(inputId: string): void {
    const prefix = `${inputId}:`;
    for (const [key, handles] of this.heldNotes) {
      if (!key.startsWith(prefix)) continue;
      for (const handle of handles) this.options.releaseNote(handle);
      this.heldNotes.delete(key);
    }
  }

  private handleMessage(inputId: string, data: ArrayLike<number>): void {
    const message = decodeMidiNoteMessage(data);
    if (!message) return;
    const key = `${inputId}:${message.channel}:${message.pitch}`;

    if (message.kind === 'noteOff') {
      const handles = this.heldNotes.get(key);
      const handle = handles?.pop();
      if (handle) this.options.releaseNote(handle);
      if (!handles?.length) this.heldNotes.delete(key);
      return;
    }

    const channel = this.options.getSelectedChannel();
    if (!channel || channel.muted) return;
    const handle = this.options.startNote(channel, message.pitch, message.velocity);
    if (!handle) return; // One-shot drum and sampler voices keep their natural envelope.
    const handles = this.heldNotes.get(key) ?? [];
    handles.push(handle);
    this.heldNotes.set(key, handles);
  }

  private updateState(state: MidiInputState): void {
    this.state = { ...state, inputNames: [...state.inputNames] };
    const snapshot = this.getState();
    this.listeners.forEach((listener) => listener(snapshot));
  }
}
