#!/usr/bin/env node
/**
 * 独立启动本机 Firecrawl runner。
 *
 * 用法：`FIRECRAWL_RUNNER_PORT=8787 firecrawl-runner`；默认监听 `127.0.0.1:8787`。
 *
 * @module @coridis/firecrawl-runner/bin
 */

import { startRunnerServer } from './server.js'

const host = process.env['FIRECRAWL_RUNNER_HOST']?.trim() || '127.0.0.1'
const portRaw = process.env['FIRECRAWL_RUNNER_PORT']?.trim()
const port = portRaw ? Number(portRaw) : 8787
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`无效的 FIRECRAWL_RUNNER_PORT：${portRaw}`)
  process.exit(2)
}

const handle = await startRunnerServer({ host, port })
console.log(`firecrawl-runner listening on http://${handle.host}:${handle.port}`)

const shutdown = (): void => {
  void handle.close().then(() => process.exit(0))
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
