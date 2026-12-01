import { useCallback, useEffect, useRef, useState } from 'react';
import { Channel } from '../model/types';
import { audioEngine } from '../audio/audioEngine';
import {
  MidiAccessLike,
  MidiInputController,
  MidiInputState,
} from '../audio/midiInputController';

type NavigatorWithMidi = {
  requestMIDIAccess?: (options?: { sysex?: boolean }) => Promise<MidiAccessLike>;
};

export function useMidiInput(selectedChannel: Channel | undefined): {
  state: MidiInputState;
  connect: () => Promise<void>;
  disconnect: () => void;
} {
  const selectedChannelRef = useRef(selectedChannel);
  selectedChannelRef.current = selectedChannel;

  const controllerRef = useRef<MidiInputController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new MidiInputController({
      getSelectedChannel: () => selectedChannelRef.current,
      startNote: (channel, pitch, velocity) =>
        audioEngine.triggerMidiChannelLive(channel, pitch, velocity),
      releaseNote: (handle) => audioEngine.releaseLiveChannelNote(handle),
    });
  }
  const controller = controllerRef.current;
  const [state, setState] = useState<MidiInputState>(() => controller.getState());

  useEffect(() => controller.subscribe(setState), [controller]);
  useEffect(() => {
    const releaseOnBlur = () => controller.releaseAllNotes();
    const releaseWhenHidden = () => {
      if (document.visibilityState === 'hidden') controller.releaseAllNotes();
    };
    window.addEventListener('blur', releaseOnBlur);
    document.addEventListener('visibilitychange', releaseWhenHidden);
    return () => {
      window.removeEventListener('blur', releaseOnBlur);
      document.removeEventListener('visibilitychange', releaseWhenHidden);
    };
  }, [controller]);
  useEffect(() => () => controller.disconnect(false), [controller]);

  const connect = useCallback(async () => {
    const midiNavigator = navigator as NavigatorWithMidi;
    const requestMIDIAccess = midiNavigator.requestMIDIAccess?.bind(navigator);
    await controller.connect(
      requestMIDIAccess ? () => requestMIDIAccess({ sysex: false }) : undefined
    );
  }, [controller]);
  const disconnect = useCallback(() => controller.disconnect(), [controller]);

  return { state, connect, disconnect };
}
