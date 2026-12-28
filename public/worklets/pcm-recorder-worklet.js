/**
 * AsimR 无损立体声 PCM 采集 AudioWorkletProcessor
 * 直接从 Web Audio 渲染线程采集未压缩 Float32 左右声道采样，
 * 分块回传主线程编码为 48kHz / 24-bit RIFF WAV。
 */
class PcmRecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._recording = false;
    this._chunkSize = 4096;
    this._bufL = new Float32Array(this._chunkSize);
    this._bufR = new Float32Array(this._chunkSize);
    this._offset = 0;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'start') {
        this._recording = true;
        this._offset = 0;
      } else if (msg.type === 'stop') {
        this._recording = false;
        this._flush();
        this.port.postMessage({ type: 'stopped' });
      }
    };
  }

  _flush() {
    if (this._offset <= 0) return;
    const outL = this._bufL.slice(0, this._offset);
    const outR = this._bufR.slice(0, this._offset);
    this._offset = 0;
    this.port.postMessage(
      { type: 'chunk', left: outL, right: outR },
      [outL.buffer, outR.buffer]
    );
  }

  process(inputs) {
    if (!this._recording) return true;
    const input = inputs[0];
    if (!input || input.length === 0) return true;

    const chL = input[0];
    const chR = input.length > 1 ? input[1] : input[0];
    if (!chL) return true;

    const len = chL.length;
    for (let i = 0; i < len; i++) {
      this._bufL[this._offset] = chL[i];
      this._bufR[this._offset] = chR ? chR[i] : chL[i];
      this._offset++;
      if (this._offset >= this._chunkSize) {
        this._flush();
      }
    }
    return true;
  }
}

registerProcessor('pcm-recorder-processor', PcmRecorderProcessor);
