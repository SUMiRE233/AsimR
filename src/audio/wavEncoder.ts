/**
 * 将主线程收集的立体声 Float32Array 分块编码为标准无损立体声 RIFF WAV。
 * 支持 24-bit Signed PCM（默认，匹配 48kHz / 24-bit 音源管线）或 16-bit Signed PCM。
 */
export interface WavEncodeResult {
  blob: Blob;
  url: string;
  sampleRate: number;
  bitDepth: 16 | 24;
  channels: 2;
  totalFrames: number;
  durationSec: number;
  byteLength: number;
}

export function encodeStereoWav(
  leftChunks: Float32Array[],
  rightChunks: Float32Array[],
  sampleRate: number,
  bitDepth: 16 | 24 = 24
): WavEncodeResult {
  let totalFrames = 0;
  for (let i = 0; i < leftChunks.length; i++) {
    totalFrames += leftChunks[i].length;
  }

  const numChannels = 2;
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = totalFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (linear PCM)
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let writeOffset = 44;

  for (let c = 0; c < leftChunks.length; c++) {
    const L = leftChunks[c];
    const R = rightChunks[c];
    for (let i = 0; i < L.length; i++) {
      const sL = Math.max(-1, Math.min(1, Number.isFinite(L[i]) ? L[i] : 0));
      const sR = Math.max(-1, Math.min(1, Number.isFinite(R[i]) ? R[i] : 0));

      if (bitDepth === 24) {
        writeInt24LE(view, writeOffset, sL);
        writeInt24LE(view, writeOffset + 3, sR);
        writeOffset += 6;
      } else {
        view.setInt16(writeOffset, sL < 0 ? Math.round(sL * 0x8000) : Math.round(sL * 0x7fff), true);
        view.setInt16(writeOffset + 2, sR < 0 ? Math.round(sR * 0x8000) : Math.round(sR * 0x7fff), true);
        writeOffset += 4;
      }
    }
  }

  const blob = new Blob([buffer], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);

  return {
    blob,
    url,
    sampleRate,
    bitDepth,
    channels: 2,
    totalFrames,
    durationSec: totalFrames / sampleRate,
    byteLength: buffer.byteLength,
  };
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

function writeInt24LE(view: DataView, offset: number, sample: number): void {
  let val = sample < 0 ? Math.round(sample * 0x800000) : Math.round(sample * 0x7fffff);
  if (val > 0x7fffff) val = 0x7fffff;
  if (val < -0x800000) val = -0x800000;
  const unsigned = val < 0 ? val + 0x1000000 : val;
  view.setUint8(offset, unsigned & 0xff);
  view.setUint8(offset + 1, (unsigned >> 8) & 0xff);
  view.setUint8(offset + 2, (unsigned >> 16) & 0xff);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDuration(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
}

export function makeRecordingFilename(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `asimr-binaural-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.wav`;
}
