const RIFF_HEADER_BYTES = 44;

export function pcmS16LeToWav(
  pcm: Uint8Array,
  sampleRate: number,
  channels = 1,
): Uint8Array {
  if (!Number.isInteger(sampleRate) || sampleRate <= 0) {
    throw new Error('sampleRate must be a positive integer');
  }
  if (!Number.isInteger(channels) || channels <= 0 || channels > 8) {
    throw new Error('channels must be an integer between 1 and 8');
  }

  const bytesPerSample = 2;
  const blockAlign = channels * bytesPerSample;
  if (pcm.byteLength % blockAlign !== 0) {
    throw new Error('PCM byte length must align to 16-bit channel frames');
  }

  const wav = new Uint8Array(RIFF_HEADER_BYTES + pcm.byteLength);
  const view = new DataView(wav.buffer);
  writeAscii(wav, 0, 'RIFF');
  view.setUint32(4, 36 + pcm.byteLength, true);
  writeAscii(wav, 8, 'WAVE');
  writeAscii(wav, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeAscii(wav, 36, 'data');
  view.setUint32(40, pcm.byteLength, true);
  wav.set(pcm, RIFF_HEADER_BYTES);
  return wav;
}

function writeAscii(target: Uint8Array, offset: number, text: string): void {
  for (let index = 0; index < text.length; index += 1) {
    target[offset + index] = text.charCodeAt(index);
  }
}

export function chunkText(text: string, maxChars = 1800): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];
  if (!Number.isInteger(maxChars) || maxChars < 64) {
    throw new Error('maxChars must be an integer of at least 64');
  }

  const chunks: string[] = [];
  let remaining = normalized;
  while (remaining.length > maxChars) {
    let splitAt = bestSplit(remaining, maxChars);
    if (splitAt < Math.floor(maxChars * 0.45)) splitAt = maxChars;
    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

function bestSplit(text: string, maxChars: number): number {
  const window = text.slice(0, maxChars + 1);
  const sentenceBreaks = ['. ', '! ', '? ', '; ', ': ', ', ', ' '];
  for (const marker of sentenceBreaks) {
    const index = window.lastIndexOf(marker);
    if (index >= 0) return index + marker.length;
  }
  return maxChars;
}
