/** 输出到用户磁盘的两种方式：回放直接写进选定的文件，片段交给浏览器的下载功能。 */
import type { OutputFormat } from './download-job';
import { MemorySink } from './memory-sink';
import type { ByteSink } from './mp4-muxer';

// TypeScript 自带的 DOM 类型还没有收录这两个 Chromium 接口
declare global {
  interface Window {
    showSaveFilePicker(options: {
      suggestedName: string;
      types: Array<{ accept: Record<string, string[]> }>;
    }): Promise<FileSystemFileHandle>;
  }
  interface FileSystemFileHandle {
    remove?(): Promise<void>;
  }
}

const MIME: Record<OutputFormat, string> = { mp4: 'video/mp4', ts: 'video/mp2t' };

export interface FileOutput {
  fileName: string;
  sink: ByteSink;
  /** 完成写入，文件此时才真正出现在磁盘上 */
  close(): Promise<void>;
  /** 放弃写入，不留下残缺文件 */
  discard(): Promise<void>;
}

/** 弹出保存对话框。必须直接由点击触发；用户点取消时返回 null */
export async function pickFile(suggestedName: string, format: OutputFormat): Promise<FileOutput | null> {
  let handle: FileSystemFileHandle;
  try {
    handle = await window.showSaveFilePicker({
      suggestedName,
      types: [{ accept: { [MIME[format]]: [`.${format}`] } }],
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null;
    throw error;
  }
  // 数据先写进浏览器的临时文件，close() 之后才替换成正式文件
  const stream = await handle.createWritable();
  return {
    fileName: handle.name,
    sink: {
      write: (data, position) => stream.write({ type: 'write', position, data: data as BufferSource }),
    },
    close: () => stream.close(),
    async discard() {
      await stream.abort().catch(() => {});
      // 对话框会先建一个空文件。只删空的，避免误删用户选择覆盖的旧文件
      const file = await handle.getFile().catch(() => null);
      if (file?.size === 0) await handle.remove?.().catch(() => {});
    },
  };
}

/** 浏览器开始下载时就会接管 Blob，留 1 分钟足够，之后释放这几十 MB 内存 */
const REVOKE_DELAY_MS = 60_000;

/**
 * 片段最长约 1 分钟，几十 MB，放在内存里拼好后交给浏览器下载，不弹保存对话框。
 * 用 <a download> 而不是 downloads 接口，可以少申请一个权限；进度和磁盘错误由浏览器的下载栏显示。
 */
export function createMemoryOutput(fileName: string, format: OutputFormat): FileOutput {
  const sink = new MemorySink();
  return {
    fileName,
    sink,
    async close() {
      const url = URL.createObjectURL(sink.toBlob(MIME[format]));
      Object.assign(document.createElement('a'), { href: url, download: fileName }).click();
      setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
    },
    async discard() {},
  };
}
