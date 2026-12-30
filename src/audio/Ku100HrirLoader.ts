export interface Ku100HrirMeta {
  version: number;
  sampleRate: number;
  taps: number;
  radii: number[];
  directionCount: number;
  int16Scale: number;
  binaryFile: string;
  binaryBytes: number;
  attribution: string;
  directions: number[][];
}

export interface Ku100HrirTable {
  sampleRate: number;
  taps: number;
  radii: number[];
  dirCount: number;
  dirs: Float32Array;
  irData: Float32Array;
  attribution: string;
}

let cachedTable: Ku100HrirTable | null = null;
let loadPromise: Promise<Ku100HrirTable | null> | null = null;

export function getLoadedKu100HrirTable(): Ku100HrirTable | null {
  return cachedTable;
}

export async function loadKu100HrirTable(
  resolveUrl: (relPath: string) => string
): Promise<Ku100HrirTable | null> {
  if (cachedTable) return cachedTable;
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    try {
      const metaRes = await fetch(resolveUrl('/acoustics/ku100_nf_hrir.json'));
      if (!metaRes.ok) throw new Error(`HTTP ${metaRes.status} for ku100_nf_hrir.json`);
      const meta = (await metaRes.json()) as Ku100HrirMeta;

      const binRes = await fetch(resolveUrl(meta.binaryFile || '/acoustics/ku100_nf_hrir.bin'));
      if (!binRes.ok) throw new Error(`HTTP ${binRes.status} for ku100_nf_hrir.bin`);
      const buf = await binRes.arrayBuffer();
      const i16 = new Int16Array(buf);
      const irData = new Float32Array(i16.length);
      const scale = meta.int16Scale;
      for (let i = 0; i < i16.length; i++) {
        irData[i] = i16[i] * scale;
      }

      const dirs = new Float32Array(meta.directionCount * 3);
      for (let i = 0; i < meta.directionCount; i++) {
        const d = meta.directions[i];
        dirs[i * 3] = d[0];
        dirs[i * 3 + 1] = d[1];
        dirs[i * 3 + 2] = d[2];
      }

      cachedTable = {
        sampleRate: meta.sampleRate,
        taps: meta.taps,
        radii: meta.radii,
        dirCount: meta.directionCount,
        dirs,
        irData,
        attribution: meta.attribution,
      };
      return cachedTable;
    } catch (err) {
      console.warn('[AsimR] KU100 实测近场 HRIR 表加载失败，自动回退标准 Web HRTF：', err);
      return null;
    } finally {
      loadPromise = null;
    }
  })();

  return loadPromise;
}
