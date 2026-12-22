/**
 * 隐藏 DOM 的受控交互渲染：启动带调试端口的无头 Chrome，经 DevTools 协议执行
 * 点击 / 滚动 / 等待后导出 DOM。
 *
 * 只做确定性的公开内容展开（展开折叠区、点「加载更多」、滚动触发懒加载、切换标签页），
 * 不做反爬对抗，也不执行页面里除被点击元素自身事件之外的任何指令。
 *
 * @module @coridis/web-render-chrome/cdp
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebFetchAction } from '@coridis/web'

/** 默认 dump-dom 与 CDP 共用的一组启动参数。 */
export function baseChromeFlags(): string[] {
  return [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-sync',
    '--disable-default-apps',
    '--no-first-run',
    '--hide-scrollbars',
    '--mute-audio',
    // 图片与视频不参与结构抽取，关掉可显著降低内存与流量
    '--blink-settings=imagesEnabled=false',
  ]
}

export interface CdpRenderOptions {
  readonly binary: string
  /** 启动参数（不含 `--user-data-dir` 与 `about:blank`）。 */
  readonly launchArgs: readonly string[]
  readonly url: string
  readonly actions: readonly WebFetchAction[]
  readonly timeoutMs: number
  readonly pageTimeoutMs: number
  readonly maxHtmlBytes: number
  readonly signal: AbortSignal
  /** 本机账号的站点会话 Cookie 头；只对当前 URL 命中域名的才会传进来。 */
  readonly cookies?: string
}

/** 把 Cookie 头拆成 name / value 对；空段与没有等号的段跳过。 */
export function parseCookiePairs(header: string): Array<{ name: string; value: string }> {
  const pairs: Array<{ name: string; value: string }> = []
  for (const part of header.split(';')) {
    const at = part.indexOf('=')
    if (at <= 0) continue
    const name = part.slice(0, at).trim()
    const value = part.slice(at + 1).trim()
    if (name) pairs.push({ name, value })
  }
  return pairs
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('交互渲染已取消'))
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const onAbort = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      reject(new Error('交互渲染已取消'))
    }
    timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

interface EvaluateResponse {
  readonly result?: { readonly value?: unknown }
  readonly exceptionDetails?: { readonly text?: string; readonly exception?: { readonly description?: string } }
}

export interface InteractiveRenderResult {
  readonly html: string
  readonly finalUrl: string
}

/**
 * 用 CDP 渲染并执行受控动作后导出 DOM。
 *
 * 流程：spawn Chrome（随机调试端口、临时 profile）→ 从 stderr 取 DevTools 地址 →
 * 连接 WebSocket → 新建标签页并等待 load 完成 → 依次执行动作 → 读取
 * `document.documentElement.outerHTML`。任何一步失败都抛错，不在超时后返回半成品。
 */
export async function renderInteractive(options: CdpRenderOptions): Promise<InteractiveRenderResult> {
  const profile = mkdtempSync(join(tmpdir(), 'coridis-chrome-'))
  const deadline = AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)])
  const chrome: ChildProcess = spawn(
    options.binary,
    [...options.launchArgs, `--user-data-dir=${profile}`, 'about:blank'],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  )
  let ws: WebSocket | undefined
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  let nextId = 0

  const rejectPending = (error: Error): void => {
    for (const entry of pending.values()) entry.reject(error)
    pending.clear()
  }

  try {
    const wsUrl = await new Promise<string>((resolve, reject) => {
      let buffer = ''
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const cleanup = (): void => {
        if (timer !== undefined) clearTimeout(timer)
        chrome.stderr?.off('data', onData)
        chrome.off('exit', onExit)
        deadline.removeEventListener('abort', onAbort)
      }
      const finish = (action: () => void): void => {
        if (settled) return
        settled = true
        cleanup()
        action()
      }
      const onData = (chunk: Buffer | string): void => {
        buffer += chunk.toString()
        const matched = /DevTools listening on (ws:\/\/\S+)/.exec(buffer)
        if (matched?.[1]) finish(() => resolve(matched[1]!))
      }
      const onExit = (code: number | null): void => {
        finish(() => reject(new Error(`Chrome 启动失败（退出码 ${code}）`)))
      }
      const onAbort = (): void => {
        finish(() => reject(new Error('交互渲染已取消或超时')))
      }
      timer = setTimeout(() => finish(() => reject(new Error('Chrome 启动超时（未输出 DevTools 地址）'))), 15_000)
      chrome.stderr?.on('data', onData)
      chrome.once('exit', onExit)
      deadline.addEventListener('abort', onAbort, { once: true })
    })

    ws = new WebSocket(wsUrl)
    await new Promise<void>((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const cleanup = (): void => {
        if (timer !== undefined) clearTimeout(timer)
        ws!.removeEventListener('open', onOpen)
        ws!.removeEventListener('error', onError)
        ws!.removeEventListener('close', onClose)
        deadline.removeEventListener('abort', onAbort)
      }
      const finish = (action: () => void): void => {
        if (settled) return
        settled = true
        cleanup()
        action()
      }
      const onOpen = (): void => finish(resolve)
      const onError = (): void => finish(() => reject(new Error('无法连接 Chrome DevTools 协议')))
      const onClose = (): void => finish(() => reject(new Error('Chrome DevTools 连接已关闭')))
      const onAbort = (): void => finish(() => reject(new Error('交互渲染已取消或超时')))
      timer = setTimeout(() => finish(() => reject(new Error('连接 Chrome DevTools 超时'))), 5_000)
      ws!.addEventListener('open', onOpen, { once: true })
      ws!.addEventListener('error', onError, { once: true })
      ws!.addEventListener('close', onClose, { once: true })
      deadline.addEventListener('abort', onAbort, { once: true })
    })

    ws.addEventListener('message', (event) => {
      const raw = typeof event.data === 'string' ? event.data : String(event.data)
      let message: { id?: number; result?: unknown; error?: { message?: string } }
      try {
        message = JSON.parse(raw) as typeof message
      } catch {
        return
      }
      if (typeof message.id !== 'number') return
      const entry = pending.get(message.id)
      if (!entry) return
      pending.delete(message.id)
      if (message.error) entry.reject(new Error(message.error.message ?? 'DevTools 协议调用失败'))
      else entry.resolve(message.result)
    })
    ws.addEventListener('close', () => rejectPending(new Error('Chrome DevTools 连接已关闭')))
    deadline.addEventListener(
      'abort',
      () => {
        rejectPending(new Error('交互渲染已取消或超时'))
        try {
          ws?.close()
        } catch {
          // 连接已关闭时忽略
        }
      },
      { once: true },
    )

    const send = <T>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> => {
      if (deadline.aborted) return Promise.reject(new Error('交互渲染已取消或超时'))
      const id = ++nextId
      return new Promise<T>((resolve, reject) => {
        pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
        try {
          ws!.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
        } catch (error) {
          pending.delete(id)
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      })
    }

    const created = await send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' })
    const attached = await send<{ sessionId: string }>('Target.attachToTarget', {
      targetId: created.targetId,
      flatten: true,
    })
    const sessionId = attached.sessionId
    await send('Runtime.enable', {}, sessionId)
    await send('Page.enable', {}, sessionId)
    if (options.cookies) {
      // 先设 Cookie 再导航：本站的登录态决定首屏返回什么，晚一步拿到的
      // 仍是登录前的空壳。
      try {
        const parsed = new URL(options.url)
        await send('Network.enable', {}, sessionId)
        await send(
          'Network.setCookies',
          {
            cookies: parseCookiePairs(options.cookies).map((pair) => ({
              name: pair.name,
              value: pair.value,
              domain: parsed.hostname,
              path: '/',
              secure: parsed.protocol === 'https:',
            })),
          },
          sessionId,
        )
      } catch {
        // Cookie 设不进去不该让渲染失败：退化成未登录抓取，由上层判定内容
      }
    }
    // 先附加到空白页再导航：直接 createTarget 带目标地址时，页面跨进程换主会让刚拿到的会话失效
    await send('Page.navigate', { url: options.url }, sessionId)

    const evaluate = async (expression: string): Promise<unknown> => {
      const response = await send<EvaluateResponse>(
        'Runtime.evaluate',
        { expression, returnByValue: true, awaitPromise: true },
        sessionId,
      )
      if (response.exceptionDetails) {
        throw new Error(
          `页面脚本执行失败：${response.exceptionDetails.exception?.description ?? response.exceptionDetails.text ?? '未知错误'}`,
        )
      }
      return response.result?.value
    }

    const readyDeadline = Date.now() + options.pageTimeoutMs
    while (true) {
      if (deadline.aborted) throw new Error('交互渲染已取消或超时')
      const ready = await evaluate(
        `location.href !== 'about:blank' && document.readyState === 'complete'`,
      )
      if (ready === true || Date.now() >= readyDeadline) break
      await delay(200, deadline)
    }
    if (deadline.aborted) throw new Error('交互渲染已取消或超时')
    // 给首屏脚本与异步请求留一点落定时间（与 dump-dom 的虚拟时间预算作用相当）
    await delay(400, deadline)

    for (const action of options.actions) {
      if (action.type === 'click') {
        if (!action.selector) throw new Error('click 动作缺少 selector')
        const times = clampInt(action.times, 1, 1, 10)
        const waitMs = clampInt(action.waitMs, 500, 0, 10_000)
        for (let index = 0; index < times; index += 1) {
          const outcome = await evaluate(`(() => {
            const el = document.querySelector(${JSON.stringify(action.selector)});
            if (!el) return 'missing';
            el.scrollIntoView({ block: 'center', inline: 'center' });
            el.click();
            return 'ok';
          })()`)
          if (outcome === 'missing') {
            throw new Error(
              `交互动作未找到要点击的元素：${action.selector}（可先用 format=outline 查看页面结构再定选择器）`,
            )
          }
          await delay(waitMs, deadline)
        }
      } else if (action.type === 'scroll') {
        const times = clampInt(action.times, 3, 1, 20)
        const waitMs = clampInt(action.waitMs, 1_000, 0, 10_000)
        for (let index = 0; index < times; index += 1) {
          await evaluate('window.scrollTo(0, document.documentElement.scrollHeight); true')
          await delay(waitMs, deadline)
        }
      } else if (action.type === 'wait') {
        await delay(clampInt(action.waitMs, 1_000, 0, 15_000), deadline)
      } else {
        const unknown: unknown = (action as { type?: unknown }).type
        throw new Error(`不支持的交互动作类型：${String(unknown)}`)
      }
    }

    const raw = await evaluate(
      `JSON.stringify({ href: location.href, html: document.documentElement.outerHTML })`,
    )
    if (typeof raw !== 'string') throw new Error('导出渲染结果失败')
    const parsed = JSON.parse(raw) as { href?: string; html?: string }
    const html = parsed.html ?? ''
    if (html.length > options.maxHtmlBytes) {
      throw new Error(`渲染结果超过上限（${html.length} > ${options.maxHtmlBytes} 字节）：${options.url}`)
    }
    const finalUrl = parsed.href && parsed.href !== 'about:blank' ? parsed.href : options.url
    return { html, finalUrl }
  } finally {
    rejectPending(new Error('交互渲染已结束'))
    try {
      ws?.close()
    } catch {
      // 连接已关闭时忽略
    }
    if (chrome.exitCode === null && chrome.signalCode === null) {
      chrome.kill('SIGKILL')
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 1_000)
        chrome.once('exit', () => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
    // 进程刚退出时 profile 目录可能还有未落盘的子文件，重试几次即可；清不掉也只是临时目录残留
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    } catch {
      // 忽略
    }
  }
}
