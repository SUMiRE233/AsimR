/**
 * AsimR 实测 Neumann KU100 近场 HRIR 双耳 FIR 卷积 AudioWorklet
 * - 1 个单声道输入 -> 1 个双声道立体声输出
 * - 支持 4 层实测距离壳体 (0.25 / 0.50 / 1.00 / 1.50 m) 与 146 方向球面插值
 * - 切换位置时执行 128 采样线性交叉淡化，避免滤波切换爆音
 */
class Ku100HrirProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ready = false;
    this.taps = 128;
    this.dirCount = 0;
    this.radii = [0.25, 0.5, 1.0, 1.5];
    this.dirs = null; // Float32Array [D * 3]
    this.irData = null; // Float32Array [R * D * 2 * T]

    this.ringSize = 256; // >= 2 * taps, power of 2
    this.ringMask = 255;
    this.ring = new Float32Array(this.ringSize);
    this.ringIdx = 0;

    this.curL = new Float32Array(128);
    this.curR = new Float32Array(128);
    this.nextL = new Float32Array(128);
    this.nextR = new Float32Array(128);
    this.fadeRemaining = 0;
    this.fadeTotal = 128;
    this.curGain = 1.0;
    this.nextGain = 1.0;

    this.lastX = 0.25;
    this.lastY = 0.0;
    this.lastZ = -0.18;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'table') {
        this.taps = msg.taps;
        this.radii = msg.radii;
        this.dirCount = msg.dirCount;
        this.dirs = msg.dirs;
        this.irData = msg.irData;
        if (this.curL.length !== this.taps) {
          this.curL = new Float32Array(this.taps);
          this.curR = new Float32Array(this.taps);
          this.nextL = new Float32Array(this.taps);
          this.nextR = new Float32Array(this.taps);
        }
        this.ready = true;
        this._computeTargetFilter(this.lastX, this.lastY, this.lastZ, true);
      } else if (msg.type === 'pos') {
        const dx = msg.x - this.lastX;
        const dy = msg.y - this.lastY;
        const dz = msg.z - this.lastZ;
        if (dx * dx + dy * dy + dz * dz < 1e-6 && this.ready) return;
        this.lastX = msg.x;
        this.lastY = msg.y;
        this.lastZ = msg.z;
        if (this.ready) {
          this._computeTargetFilter(msg.x, msg.y, msg.z, false);
        }
      }
    };
  }

  _computeTargetFilter(x, y, z, immediate) {
    const r = Math.hypot(x, y, z);
    const invR = r > 1e-5 ? 1.0 / r : 1.0;
    const ux = r > 1e-5 ? x * invR : 0.0;
    const uy = r > 1e-5 ? y * invR : 0.0;
    const uz = r > 1e-5 ? z * invR : -1.0;

    // 选出球面上点积最大的 top-3 方向（power-4 权重，锐利且连续）
    let i0 = 0, i1 = 0, i2 = 0;
    let d0 = -2, d1 = -2, d2 = -2;
    const dirs = this.dirs;
    const D = this.dirCount;
    for (let i = 0; i < D; i++) {
      const o = i * 3;
      const dot = dirs[o] * ux + dirs[o + 1] * uy + dirs[o + 2] * uz;
      if (dot > d0) {
        d2 = d1; i2 = i1;
        d1 = d0; i1 = i0;
        d0 = dot; i0 = i;
      } else if (dot > d1) {
        d2 = d1; i2 = i1;
        d1 = dot; i1 = i;
      } else if (dot > d2) {
        d2 = dot; i2 = i;
      }
    }

    const w0 = Math.pow(Math.max(0.0, d0), 4);
    const w1 = Math.pow(Math.max(0.0, d1), 4);
    const w2 = Math.pow(Math.max(0.0, d2), 4);
    // 若极度接近主方向，避免微弱多方向相加造成梳状滤波
    let a0 = w0, a1 = w1, a2 = w2;
    if (d0 > 0.996) {
      a0 = 1.0; a1 = 0.0; a2 = 0.0;
    } else {
      const ws = a0 + a1 + a2;
      if (ws > 1e-8) {
        a0 /= ws; a1 /= ws; a2 /= ws;
      } else {
        a0 = 1.0; a1 = 0.0; a2 = 0.0;
      }
    }

    // 距离壳体插值区间 [0.25, 0.50, 1.00, 1.50]
    const radii = this.radii;
    const R = radii.length;
    let ri0 = 0;
    let ri1 = 0;
    let rt = 0.0;
    let extraGain = 1.0;
    if (r <= radii[0]) {
      ri0 = 0; ri1 = 0; rt = 0.0;
      extraGain = Math.min(1.35, Math.pow(radii[0] / Math.max(0.14, r), 0.45));
    } else if (r >= radii[R - 1]) {
      ri0 = R - 1; ri1 = R - 1; rt = 0.0;
      extraGain = radii[R - 1] / r;
    } else {
      for (let k = 0; k < R - 1; k++) {
        if (r >= radii[k] && r <= radii[k + 1]) {
          ri0 = k;
          ri1 = k + 1;
          rt = (r - radii[k]) / (radii[k + 1] - radii[k]);
          break;
        }
      }
    }

    const T = this.taps;
    const shellStride = D * 2 * T;
    const dirStride = 2 * T;
    const irData = this.irData;
    const tL = immediate ? this.curL : this.nextL;
    const tR = immediate ? this.curR : this.nextR;

    const rw0 = 1.0 - rt;
    const rw1 = rt;
    const b00 = ri0 * shellStride + i0 * dirStride;
    const b01 = ri0 * shellStride + i1 * dirStride;
    const b02 = ri0 * shellStride + i2 * dirStride;
    const b10 = ri1 * shellStride + i0 * dirStride;
    const b11 = ri1 * shellStride + i1 * dirStride;
    const b12 = ri1 * shellStride + i2 * dirStride;

    for (let t = 0; t < T; t++) {
      const v0L = irData[b00 + t] * a0 + irData[b01 + t] * a1 + irData[b02 + t] * a2;
      const v0R = irData[b00 + T + t] * a0 + irData[b01 + T + t] * a1 + irData[b02 + T + t] * a2;
      if (rw1 > 1e-5) {
        const v1L = irData[b10 + t] * a0 + irData[b11 + t] * a1 + irData[b12 + t] * a2;
        const v1R = irData[b10 + T + t] * a0 + irData[b11 + T + t] * a1 + irData[b12 + T + t] * a2;
        tL[t] = (v0L * rw0 + v1L * rw1) * extraGain;
        tR[t] = (v0R * rw0 + v1R * rw1) * extraGain;
      } else {
        tL[t] = v0L * extraGain;
        tR[t] = v0R * extraGain;
      }
    }

    if (immediate) {
      this.curGain = extraGain;
      this.fadeRemaining = 0;
    } else {
      this.nextGain = extraGain;
      this.fadeRemaining = this.fadeTotal;
    }
  }

  process(inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length < 2) return true;
    const outL = output[0];
    const outR = output[1];
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0]) {
      outL.fill(0);
      outR.fill(0);
      return true;
    }
    const inCh = input[0];
    const len = outL.length;

    if (!this.ready) {
      for (let i = 0; i < len; i++) {
        outL[i] = inCh[i];
        outR[i] = inCh[i];
      }
      return true;
    }

    const ring = this.ring;
    const mask = this.ringMask;
    const T = this.taps;
    const curL = this.curL;
    const curR = this.curR;
    const nextL = this.nextL;
    const nextR = this.nextR;
    let rIdx = this.ringIdx;

    if (this.fadeRemaining > 0) {
      const fTot = this.fadeTotal;
      for (let i = 0; i < len; i++) {
        ring[rIdx] = inCh[i];
        let accCurL = 0.0, accCurR = 0.0;
        let accNextL = 0.0, accNextR = 0.0;
        for (let t = 0; t < T; t++) {
          const s = ring[(rIdx - t) & mask];
          accCurL += s * curL[t];
          accCurR += s * curR[t];
          accNextL += s * nextL[t];
          accNextR += s * nextR[t];
        }
        const alpha = 1.0 - this.fadeRemaining / fTot;
        outL[i] = accCurL * (1.0 - alpha) + accNextL * alpha;
        outR[i] = accCurR * (1.0 - alpha) + accNextR * alpha;
        rIdx = (rIdx + 1) & mask;
        if (this.fadeRemaining > 0) {
          this.fadeRemaining--;
          if (this.fadeRemaining === 0) {
            // 交换指针，零 GC 完成滤波器切换
            this.curL.set(nextL);
            this.curR.set(nextR);
            this.curGain = this.nextGain;
          }
        }
      }
    } else {
      for (let i = 0; i < len; i++) {
        ring[rIdx] = inCh[i];
        let accL = 0.0;
        let accR = 0.0;
        for (let t = 0; t < T; t++) {
          const s = ring[(rIdx - t) & mask];
          accL += s * curL[t];
          accR += s * curR[t];
        }
        outL[i] = accL;
        outR[i] = accR;
        rIdx = (rIdx + 1) & mask;
      }
    }

    this.ringIdx = rIdx;
    return true;
  }
}

registerProcessor('ku100-hrir-processor', Ku100HrirProcessor);
