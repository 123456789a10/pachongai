import type { FileSystem } from '@coridis/fs'
import type { BackendRanker } from './ranking.js'

const VERSION = 1

/**
 * 搜索后端经验的持久化文件。
 *
 * 只保存后端 id 与聚合统计，不保存检索词、结果内容或错误文本：文件可以随项目
 * 迁移，也不含凭据。后端 id 来自 provider，与目录结构无关。
 */
export class BackendMemory {
  private queue: Promise<void> = Promise.resolve()
  private writable = true

  private constructor(
    private readonly fs: FileSystem,
    private readonly path: string,
    private readonly ranker: BackendRanker,
  ) {}

  static async open(
    fs: FileSystem,
    path: string,
    ranker: BackendRanker,
  ): Promise<BackendMemory> {
    const memory = new BackendMemory(fs, path, ranker)
    await memory.load()
    return memory
  }

  /** 排队写入当前快照；返回的 Promise 在落盘后完成，调用方可以不等。 */
  save(): Promise<void> {
    if (!this.writable) return Promise.resolve()
    this.queue = this.queue.then(() => this.write()).catch(() => {})
    return this.queue
  }

  private async write(): Promise<void> {
    const data = {
      version: VERSION,
      updatedAt: Date.now(),
      backends: this.ranker.snapshot(),
      byKind: this.ranker.snapshotByKind(),
    }
    await this.fs.writeText(this.fs.resolve(this.path), JSON.stringify(data, null, 2))
  }

  private async load(): Promise<void> {
    try {
      const target = this.fs.resolve(this.path)
      const info = await this.fs.stat(target)
      if (!info || info.type !== 'file') return
      const { text } = await this.fs.readText(target)
      const parsed = JSON.parse(text) as { version?: unknown; backends?: unknown; byKind?: unknown }
      if (typeof parsed !== 'object' || parsed === null) return
      if (parsed.version !== VERSION) {
        // 未来版本可能改变字段语义；只读不写，避免用旧格式覆盖新数据。
        this.writable = false
        return
      }
      this.ranker.restore(parsed.backends)
      // 旧版本没有 byKind；缺省时按语言选择会回退到整体统计，不影响使用。
      this.ranker.restoreByKind(parsed.byKind)
    } catch {
      // 经验只影响排序；文件损坏时从冷启动开始，不阻断搜索。
    }
  }
}
