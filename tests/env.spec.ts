import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadEnv, parseEnv } from '../apps/cli/src/env.ts'

test('解析注释、空行、引号与含等号的值', () => {
  const parsed = parseEnv([
    '# 这是注释',
    '',
    'A=1',
    'B = "含 空格"',
    "C='单引号'",
    'D=a=b=c',
    'E=',
    'BAD KEY=x',
  ].join('\n'))
  assert.equal(parsed['A'], '1')
  assert.equal(parsed['B'], '含 空格')
  assert.equal(parsed['C'], '单引号')
  assert.equal(parsed['D'], 'a=b=c')
  assert.equal(parsed['E'], '')
  assert.equal(parsed['BAD KEY'], undefined)
})

test('不覆盖已存在的环境变量', () => {
  const dir = mkdtempSync(join(tmpdir(), 'coridis-env-'))
  writeFileSync(join(dir, '.env'), 'CORIDIS_ENV_TEST=from-file\n')
  process.env['CORIDIS_ENV_TEST'] = 'from-env'

  loadEnv(dir)
  assert.equal(process.env['CORIDIS_ENV_TEST'], 'from-env')

  delete process.env['CORIDIS_ENV_TEST']
})

test('加载后能把新键填进 process.env', () => {
  const dir = mkdtempSync(join(tmpdir(), 'coridis-env-'))
  writeFileSync(join(dir, '.env'), 'CORIDIS_ENV_FILLED=filled\n')
  delete process.env['CORIDIS_ENV_FILLED']

  const loaded = loadEnv(dir)
  assert.ok(loaded.some((file) => file.endsWith('.env')))
  assert.equal(process.env['CORIDIS_ENV_FILLED'], 'filled')

  delete process.env['CORIDIS_ENV_FILLED']
})
