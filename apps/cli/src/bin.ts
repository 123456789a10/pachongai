#!/usr/bin/env node
/**
 * `coridis` 可执行入口。所有逻辑留在 `index.ts`，这里只负责进程边界。
 *
 * @module @coridis/cli/bin
 */

import { main } from './index.js'

await main(process.argv.slice(2))
