/**
 * 直连抓取失败主机的跨进程记忆。
 *
 * 跑分时每题是一个独立进程，`directFailedHosts` 的进程内记忆带不过去，
 * 维基百科这类直连拿不到（超时）的主机每道题都要再等满一次 12 秒超时才回退。
 * 把「这台主机的直连走不通」记到 `.dsh/memory/`，下一题直接走升级候选。
 *
 * 记忆会过期：主机今天直连不通不代表明天不通，过期后重新试一次直连。
 * 只保存主机与时间，不保存 URL 或页面内容。
 */

const VERSION = 1

/** 记忆有效期（ms）：跨天重新试一次直连，避免把一次性故障固化下来。 */
const TTL_MS = 12 * 60 * 60 * 1000

interface StoredHost {
  readonly failedAt: number
}

export class HostMemory {
  private queue: Promise<void> = Promise.resolve()
  private writable = true

  private constructor(
    private readonly hosts: Map<string, number>,
    private readonly write: (text: string) => Promise<void>,
  ) {}

  static async open(
    read: () => Promise<string | undefined>,
    write: (text: string) => Promise<void>,
    now = Date.now(),
  ): Promise<HostMemory> {
    const hosts = new Map<string, number>()
    try {
      const text = await read()
      if (text !== undefined) {
        const parsed = JSON.parse(text) as { version?: unknown; hosts?: Record<string, unknown> }
        if (typeof parsed === 'object' && parsed !== null) {
          if (parsed.version !== VERSION) {
            // 未来版本可能改变字段语义；只读不写，避免用旧格式覆盖新数据。
            const readOnly = new HostMemory(hosts, write)
            readOnly.writable = false
            return readOnly
          }
          for (const [host, value] of Object.entries(parsed.hosts ?? {})) {
            const failedAt = (value as StoredHost | undefined)?.failedAt
            if (typeof failedAt === 'number' && now - failedAt < TTL_MS) hosts.set(host, failedAt)
          }
        }
      }
    } catch {
      // 记忆只影响走哪个后端；文件损坏时从空开始，不阻断抓取。
    }
    return new HostMemory(hosts, write)
  }

  has(host: string, now = Date.now()): boolean {
    const failedAt = this.hosts.get(host)
    if (failedAt === undefined) return false
    if (now - failedAt >= TTL_MS) {
      this.hosts.delete(host)
      return false
    }
    return true
  }

  /** 记下一次直连失败；返回的 Promise 在落盘后完成，调用方可以不等。 */
  record(host: string, now = Date.now()): Promise<void> {
    this.hosts.set(host, now)
    if (!this.writable) return Promise.resolve()
    this.queue = this.queue.then(() => this.flush()).catch(() => {})
    return this.queue
  }

  private async flush(): Promise<void> {
    const hosts: Record<string, StoredHost> = {}
    for (const [host, failedAt] of this.hosts) hosts[host] = { failedAt }
    await this.write(JSON.stringify({ version: VERSION, hosts }, null, 2))
  }
}
