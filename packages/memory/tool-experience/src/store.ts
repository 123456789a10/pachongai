import type { FileSystem } from '@coridis/fs'
import { emptyExperience, type Experience } from './experience.js'

/**
 * 经验存储：启动时读回，每次记录后排队写盘。
 *
 * 写队列串行执行，避免并发工具调用用旧快照覆盖新快照；文件损坏只影响建议，
 * 因此读取失败时从空经验开始，不阻断工具执行。
 */
export class ExperienceStore {
  readonly data: Experience = emptyExperience()
  private readonly ready: Promise<void>
  private queue: Promise<void> = Promise.resolve()

  constructor(
    private readonly fs: FileSystem,
    private readonly path: string,
    private readonly persist: boolean,
  ) {
    this.ready = persist ? this.load() : Promise.resolve()
  }

  async whenReady(): Promise<void> {
    await this.ready
  }

  /** 排队写入当前快照；失败不打断工具调用。 */
  save(): void {
    if (!this.persist) return
    this.queue = this.queue.then(() => this.write()).catch(() => {})
  }

  private async write(): Promise<void> {
    await this.ready
    await this.fs.writeText(this.fs.resolve(this.path), JSON.stringify(this.data, null, 2))
  }

  private async load(): Promise<void> {
    try {
      const target = this.fs.resolve(this.path)
      const info = await this.fs.stat(target)
      if (!info || info.type !== 'file') return
      const { text } = await this.fs.readText(target)
      const parsed = JSON.parse(text) as Partial<Experience>
      if (parsed.version !== 1 || typeof parsed.tools !== 'object' || parsed.tools === null) return
      Object.assign(this.data.tools, parsed.tools)
    } catch {
      // 经验文件损坏或不可读时从空开始：它只影响建议，不应阻断工具调用。
    }
  }
}
