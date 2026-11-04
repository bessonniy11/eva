/**
 * Windows Bluetooth Classic headsets often provide a Stereo (A2DP) playback
 * device and a Hands-Free (HFP) microphone. Opening the latter can disconnect
 * the former. Detect from Chromium audio device labels.
 */
type AudioDevice = Pick<MediaDeviceInfo, 'kind' | 'deviceId' | 'label'>;

function deviceFor(
  devices: AudioDevice[],
  kind: 'audioinput' | 'audiooutput',
  id: string,
): AudioDevice | undefined {
  const available = devices.filter(device => device.kind === kind);
  if (id) return available.find(device => device.deviceId === id);
  return available.find(device => device.deviceId === 'default');
}

function bluetoothModel(label: string): string | null {
  const found = label.match(/\((.+)\)\s*\(Bluetooth\)/i);
  if (!found) return null;
  return found[1]
    .replace(/hands[-\s]?free(?:\s+ag\s+audio)?|stereo/gi, '')
    .replace(/[()]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Warn only when input and output are from the same Bluetooth headset. */
export function incompatibleBluetoothAudioRoute(
  devices: AudioDevice[],
  microphoneId: string,
  speakerId: string,
): boolean {
  const mic = deviceFor(devices, 'audioinput', microphoneId);
  const speaker = deviceFor(devices, 'audiooutput', speakerId);
  if (!mic || !speaker || !/hands[-\s]?free/i.test(mic.label) ||
      !/stereo/i.test(speaker.label)) return false;
  const micModel = bluetoothModel(mic.label);
  const speakerModel = bluetoothModel(speaker.label);
  return Boolean(micModel && speakerModel && micModel === speakerModel);
}

export function alternativeMicrophone(
  devices: AudioDevice[],
): AudioDevice | undefined {
  const choices = devices.filter(device => device.kind === 'audioinput' &&
    device.deviceId !== 'default' && device.deviceId !== 'communications' &&
    !/hands[-\s]?free|virtual cable|cable output|handsfree/i.test(device.label));
  return choices.find(device => /logitech webcam/i.test(device.label)) ?? choices[0];
}
