import type { FileSystem } from '@coridis/fs'
import { emptyExperience, type Experience } from './experience.js'

type ReadResult =
  | { readonly kind: 'ok'; readonly tools: Record<string, unknown> }
  | { readonly kind: 'missing' }
  | { readonly kind: 'invalid' }

/**
 * 经验存储：启动时读回，每次记录后排队写盘。
 *
 * 写队列串行执行，避免并发工具调用用旧快照覆盖新快照；文件损坏只影响建议，
 * 因此读取失败时从空经验开始，不阻断工具执行。未知版本只读不写，避免旧代码
 * 覆盖新格式。旧版 `.coridis` 文件在新文件不存在时读入，并立即写到新路径。
 */
export class ExperienceStore {
  readonly data: Experience = emptyExperience()
  private readonly ready: Promise<void>
  private queue: Promise<void> = Promise.resolve()
  private writable = true

  constructor(
    private readonly fs: FileSystem,
    private readonly path: string,
    private readonly legacyPath: string,
    private readonly persist: boolean,
  ) {
    this.ready = persist ? this.load() : Promise.resolve()
  }

  async whenReady(): Promise<void> {
    await this.ready
  }

  /** 排队写入当前快照；失败不打断工具调用。 */
  save(): void {
    if (!this.persist || !this.writable) return
    this.queue = this.queue.then(() => this.write()).catch(() => {})
  }

  private async write(): Promise<void> {
    await this.ready
    await this.fs.writeText(this.fs.resolve(this.path), JSON.stringify(this.data, null, 2))
  }

  private async load(): Promise<void> {
    const current = await this.read(this.path)
    if (current.kind === 'invalid') {
      this.writable = false
      return
    }
    if (current.kind === 'ok') {
      Object.assign(this.data.tools, current.tools)
      return
    }

    if (!this.legacyPath || this.legacyPath === this.path) return
    const legacy = await this.read(this.legacyPath)
    if (legacy.kind !== 'ok') return
    Object.assign(this.data.tools, legacy.tools)

    try {
      await this.fs.writeText(this.fs.resolve(this.path), JSON.stringify(this.data, null, 2))
    } catch {
      // 迁移写入失败时仍保留内存中的数据，下次记录会重试。
    }
  }

  private async read(path: string): Promise<ReadResult> {
    try {
      const target = this.fs.resolve(path)
      const info = await this.fs.stat(target)
      if (!info || info.type !== 'file') return { kind: 'missing' }
      const { text } = await this.fs.readText(target)
      const parsed = JSON.parse(text) as Partial<Experience>
      if (parsed.version !== 1 || typeof parsed.tools !== 'object' || parsed.tools === null) {
        return { kind: 'invalid' }
      }
      return { kind: 'ok', tools: parsed.tools }
    } catch {
      // 文件存在但不可读或损坏：按不兼容处理，避免用空快照覆盖原文件。
      return { kind: 'invalid' }
    }
  }
}
