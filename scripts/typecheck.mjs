#!/usr/bin/env node
/**
 * 逐个包执行 `tsc --noEmit`。
 *
 * 跳过没有 tsconfig.json 的包（例如 packages/bundle/base 只是装配行，
 * 没有 TypeScript 源码）。任何包报错即以非零码退出。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const roots = ['packages', 'apps']
const targets = []

for (const root of roots) {
  if (!existsSync(root)) continue
  for (const group of readdirSync(root, { withFileTypes: true })) {
    if (!group.isDirectory()) continue
    const groupPath = join(root, group.name)
    if (root === 'apps') {
      targets.push(groupPath)
      continue
    }
    for (const pkg of readdirSync(groupPath, { withFileTypes: true })) {
      if (pkg.isDirectory()) targets.push(join(groupPath, pkg.name))
    }
  }
}

let failed = 0
let checked = 0
for (const dir of targets.sort()) {
  if (!existsSync(join(dir, 'tsconfig.json'))) {
    console.log(`SKIP ${dir}（无 tsconfig.json）`)
    continue
  }
  checked += 1
  try {
    execFileSync('pnpm', ['-C', dir, 'exec', 'tsc', '--noEmit'], { stdio: 'pipe' })
    console.log(`OK   ${dir}`)
  } catch (error) {
    failed += 1
    console.error(`FAIL ${dir}`)
    console.error(String(error.stdout ?? error.message).trim())
  }
}

console.log(`\n${checked - failed}/${checked} 个包通过类型检查`)
process.exit(failed === 0 ? 0 : 1)
