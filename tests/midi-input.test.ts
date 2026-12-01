import test from 'node:test';
import assert from 'node:assert/strict';
import { Channel } from '../src/model/types';
import { ActiveVoiceHandle } from '../src/audio/drumSynth';
import {
  decodeMidiNoteMessage,
  MidiAccessLike,
  MidiInputController,
  MidiInputPortLike,
} from '../src/audio/midiInputController';

function makeChannel(id: number, muted = false): Channel {
  return {
    id,
    name: `Channel ${id}`,
    instrument: {
      type: 'synth',
      waveform: 'SAW',
      cutoff: 4200,
      resonance: 1,
      attack: 0.01,
      decay: 0.3,
      sustain: 0.7,
      release: 0.2,
      detune: 0,
      envAmount: 0.4,
    },
    volume: 0.8,
    pan: 0,
    muted,
    solo: false,
    color: 0,
    mixerTrack: 0,
  };
}

function makeInput(id: string, name: string): MidiInputPortLike {
  return { id, name, state: 'connected', onmidimessage: null };
}

function makeAccess(inputs: MidiInputPortLike[]): MidiAccessLike {
  return {
    inputs: { values: () => inputs.values() },
    onstatechange: null,
  };
}

function send(port: MidiInputPortLike, bytes: number[]): void {
  port.onmidimessage?.({ data: bytes });
}

test('MIDI decoder accepts note-on, note-off, and velocity-zero note-off while ignoring other messages', () => {
  assert.deepEqual(decodeMidiNoteMessage([0x93, 64, 92]), {
    kind: 'noteOn',
    channel: 3,
    pitch: 64,
    velocity: 92,
  });
  assert.deepEqual(decodeMidiNoteMessage([0x83, 64, 17]), {
    kind: 'noteOff',
    channel: 3,
    pitch: 64,
    velocity: 17,
  });
  assert.deepEqual(decodeMidiNoteMessage([0x93, 64, 0]), {
    kind: 'noteOff',
    channel: 3,
    pitch: 64,
    velocity: 0,
  });
  assert.equal(decodeMidiNoteMessage([0xb3, 64, 127]), null);
  assert.equal(decodeMidiNoteMessage([0x93, 64]), null);
});

test('MIDI controller routes held notes to the selected channel and releases overlapping pitches LIFO', async () => {
  const input = makeInput('keyboard-1', 'Studio Keyboard');
  let selected = makeChannel(1);
  const started: Array<{ channelId: number; pitch: number; velocity: number; handle: ActiveVoiceHandle }> = [];
  const released: ActiveVoiceHandle[] = [];
  const controller = new MidiInputController({
    getSelectedChannel: () => selected,
    startNote: (channel, pitch, velocity) => {
      const handle: ActiveVoiceHandle = {
        startTime: 0,
        endTime: 600,
        stop: () => undefined,
      };
      started.push({ channelId: channel.id, pitch, velocity, handle });
      return handle;
    },
    releaseNote: (handle) => released.push(handle),
  });
  const access = makeAccess([input]);
  await controller.connect(async () => access);
  assert.equal(controller.getState().status, 'connected');
  assert.deepEqual(controller.getState().inputNames, ['Studio Keyboard']);

  send(input, [0x90, 60, 41]);
  selected = makeChannel(2);
  send(input, [0x90, 60, 100]);
  assert.deepEqual(started.map((entry) => [entry.channelId, entry.pitch, entry.velocity]), [
    [1, 60, 41],
    [2, 60, 100],
  ]);

  send(input, [0x80, 60, 0]);
  assert.deepEqual(released, [started[1].handle]);
  send(input, [0x90, 60, 0]);
  assert.deepEqual(released, [started[1].handle, started[0].handle]);
  controller.disconnect();
});

test('MIDI controller ignores muted channels and releases held notes on hot unplug', async () => {
  const input = makeInput('keyboard-2', 'USB Keyboard');
  const selected = makeChannel(4);
  const released: ActiveVoiceHandle[] = [];
  const controller = new MidiInputController({
    getSelectedChannel: () => selected,
    startNote: () => ({ startTime: 0, endTime: 600, stop: () => undefined }),
    releaseNote: (handle) => released.push(handle),
  });
  const access = makeAccess([input]);
  await controller.connect(async () => access);
  send(input, [0x90, 48, 90]);
  assert.equal(released.length, 0);

  access.inputs = { values: () => [][Symbol.iterator]() };
  access.onstatechange?.(new Event('statechange'));
  assert.equal(released.length, 1);
  assert.equal(controller.getState().status, 'no-inputs');
  controller.disconnect();
  assert.equal(controller.getState().status, 'idle');
});

test('MIDI hot-plug changes release notes only from the removed input', async () => {
  const removedInput = makeInput('keyboard-removed', 'Removed Keyboard');
  const remainingInput = makeInput('keyboard-kept', 'Remaining Keyboard');
  const inputs = [removedInput, remainingInput];
  const started: ActiveVoiceHandle[] = [];
  const released: ActiveVoiceHandle[] = [];
  const controller = new MidiInputController({
    getSelectedChannel: () => makeChannel(5),
    startNote: () => {
      const handle: ActiveVoiceHandle = { startTime: 0, endTime: 600, stop: () => undefined };
      started.push(handle);
      return handle;
    },
    releaseNote: (handle) => released.push(handle),
  });
  const access = makeAccess(inputs);
  await controller.connect(async () => access);
  send(removedInput, [0x90, 52, 95]);
  send(remainingInput, [0x90, 55, 95]);

  inputs.splice(inputs.indexOf(removedInput), 1);
  access.onstatechange?.(new Event('statechange'));

  assert.deepEqual(released, [started[0]]);
  send(remainingInput, [0x80, 55, 0]);
  assert.deepEqual(released, started);
  controller.disconnect();
});

test('MIDI controller reports unsupported access and permission denial cleanly', async () => {
  const controller = new MidiInputController({
    getSelectedChannel: () => undefined,
    startNote: () => null,
    releaseNote: () => undefined,
  });
  await controller.connect(undefined);
  assert.equal(controller.getState().status, 'unsupported');
  await controller.connect(async () => {
    throw Object.assign(new Error('permission denied'), { name: 'NotAllowedError' });
  });
  assert.equal(controller.getState().status, 'denied');
});
