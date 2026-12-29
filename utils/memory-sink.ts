/** 内存输出目标：片段只有几十 MB，直接在内存里拼好再交给浏览器下载。 */
import type { ByteSink } from './mp4-muxer';

export class MemorySink implements ByteSink {
  /** 以写入位置为键：回头修正 mdat 头时，同一位置会直接替换旧数据 */
  private readonly chunks = new Map<number, Uint8Array>();

  async write(data: Uint8Array, position: number) {
    this.chunks.set(position, data);
  }

  toBlob(type: string): Blob {
    return new Blob([...this.chunks.values()] as BlobPart[], { type });
  }
}
