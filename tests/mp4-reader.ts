/** 单测用的最小 MP4 读取器：按索引表把每个样本取出来，等于独立复核一遍封装结果。 */

export interface ReadSample {
  data: Uint8Array;
  /** 换算到播放时间轴的秒数（已应用编辑列表） */
  time: number;
  dts: number;
  duration: number;
  key: boolean;
  description: number;
}

export interface ReadTrack {
  handler: string;
  timescale: number;
  duration: number;
  /** tkhd 里的播放时长，毫秒 */
  presentedMs: number;
  descriptions: number;
  samples: ReadSample[];
}

interface Box {
  type: string;
  start: number;
  body: number;
  end: number;
}

export function readMp4(file: Uint8Array): { boxes: string[]; tracks: ReadTrack[] } {
  const view = new DataView(file.buffer, file.byteOffset, file.length);
  const u64 = (at: number) => view.getUint32(at) * 2 ** 32 + view.getUint32(at + 4);
  const children = (start: number, end: number): Box[] => {
    const boxes: Box[] = [];
    for (let at = start; at < end; ) {
      const small = view.getUint32(at);
      const size = small === 1 ? u64(at + 8) : small;
      if (size < 8 || at + size > end) throw new Error(`box 长度错误 @${at}`);
      const type = String.fromCharCode(...file.subarray(at + 4, at + 8));
      boxes.push({ type, start: at, body: at + (small === 1 ? 16 : 8), end: at + size });
      at += size;
    }
    return boxes;
  };
  const find = (parent: Box, ...path: string[]): Box => {
    const child = path.reduce((box, type) => {
      const found = children(box.body, box.end).find((item) => item.type === type);
      if (!found) throw new Error(`缺少 ${type}`);
      return found;
    }, parent);
    return child;
  };
  const table = (box: Box, fields: number): number[][] =>
    Array.from({ length: view.getUint32(box.body + 4) }, (_, i) =>
      Array.from({ length: fields }, (_, f) => view.getUint32(box.body + 8 + (i * fields + f) * 4)),
    );
  const expand = (runs: number[][]) => runs.flatMap(([n, v]) => Array<number>(n!).fill(v!));

  const top = children(0, file.length);
  const moov = top.find((box) => box.type === 'moov')!;
  const tracks = children(moov.body, moov.end).filter((box) => box.type === 'trak').map((trak): ReadTrack => {
    const mdhd = find(trak, 'mdia', 'mdhd').body;
    const version = file[mdhd]!;
    const timescale = view.getUint32(mdhd + (version ? 20 : 12));
    const stbl = find(trak, 'mdia', 'minf', 'stbl');
    const names = children(stbl.body, stbl.end).map((box) => box.type);
    const elst = find(trak, 'edts', 'elst').body;
    const mediaStart = view.getInt32(elst + 12);

    const durations = expand(table(find(stbl, 'stts'), 2));
    const offsets = names.includes('ctts') ? expand(table(find(stbl, 'ctts'), 2)) : [];
    const keys = names.includes('stss') ? new Set(table(find(stbl, 'stss'), 1).map(([n]) => n)) : null;
    const stsz = find(stbl, 'stsz').body;
    const sizes = Array.from({ length: view.getUint32(stsz + 8) }, (_, i) => view.getUint32(stsz + 12 + i * 4));
    const chunks = table(find(stbl, 'co64'), 2).map(([high, low]) => high! * 2 ** 32 + low!);
    const layout = table(find(stbl, 'stsc'), 3);

    const samples: ReadSample[] = [];
    let dts = 0;
    let run = 0;
    chunks.forEach((chunkOffset, chunkIndex) => {
      while (layout[run + 1] && layout[run + 1]![0]! <= chunkIndex + 1) run += 1;
      let at = chunkOffset;
      for (let n = 0; n < layout[run]![1]!; n += 1) {
        const i = samples.length;
        samples.push({
          data: file.subarray(at, at + sizes[i]!),
          time: (dts + (offsets[i] ?? 0) - mediaStart) / timescale,
          dts,
          duration: durations[i]!,
          key: keys ? keys.has(i + 1) : true,
          description: layout[run]![2]!,
        });
        at += sizes[i]!;
        dts += durations[i]!;
      }
    });
    if (samples.length !== sizes.length) throw new Error('stsc 与 stsz 的样本数不一致');
    const hdlr = find(trak, 'mdia', 'hdlr').body;
    return {
      handler: String.fromCharCode(...file.subarray(hdlr + 8, hdlr + 12)),
      timescale,
      duration: version ? u64(mdhd + 24) : view.getUint32(mdhd + 16),
      presentedMs: view.getUint32(find(trak, 'tkhd').body + 20),
      descriptions: view.getUint32(find(stbl, 'stsd').body + 4),
      samples,
    };
  });
  return { boxes: top.map((box) => box.type), tracks };
}
