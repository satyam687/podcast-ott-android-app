import { mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Generates a small valid PCM WAV file (mono, 16-bit, 8 kHz) with a pleasant
 * gentle chord/tone progression so streaming and offline download endpoints
 * serve real playable audio without requiring external binaries or downloads.
 */
export function generateSampleWav(filePath, { durationSec = 4, baseFreq = 261.63 } = {}) {
  const sampleRate = 8000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const numSamples = Math.floor(sampleRate * durationSec);
  const dataSize = numSamples * numChannels * (bitsPerSample / 8);
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20);  // PCM format
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * numChannels * (bitsPerSample / 8), 28);
  buf.writeUInt16LE(numChannels * (bitsPerSample / 8), 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  const notes = [baseFreq, baseFreq * 1.25, baseFreq * 1.5, baseFreq * 1.875];
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const noteIdx = Math.min(notes.length - 1, Math.floor((i / numSamples) * notes.length));
    const localPos = ((i / numSamples) * notes.length) % 1;
    const env = Math.sin(Math.PI * Math.min(1, localPos * 1.0)) * 0.25;
    const freq = notes[noteIdx];
    const sample = Math.sin(2 * Math.PI * freq * t) * env;
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(sample * 32767))), 44 + i * 2);
  }

  writeFileSync(filePath, buf);
}

export function ensureSampleAudioFiles(storageDir, specs) {
  mkdirSync(storageDir, { recursive: true });
  for (const spec of specs) {
    const target = join(storageDir, spec.key);
    if (!existsSync(target)) {
      generateSampleWav(target, { durationSec: spec.durationSec || 4, baseFreq: spec.freq || 261.63 });
    }
  }
}
