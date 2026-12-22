import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { AnthropicAdapter, toAnthropicMessages } from '../packages/providers/llm-anthropic/src/index.ts'

const SIGNAL = new AbortController().signal

async function startSse(body: string, status = 200) {
  const captured: {
    url?: string
    headers?: Record<string, string | string[] | undefined>
    body?: unknown
  } = {}
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      captured.url = req.url
      captured.headers = req.headers
      try {
        captured.body = JSON.parse(raw)
      } catch {
        captured.body = raw
      }
      res.statusCode = status
      res.setHeader('content-type', 'text/event-stream')
      res.end(body)
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { server, base: `http://127.0.0.1:${port}`, captured }
}

function makeAdapter(base: string, name = 'ANTHROPIC_TEST') {
  process.env[`${name}_KEY`] = 'test-key'
  process.env[`${name}_BASE`] = base
  return new AnthropicAdapter({
    provider: 'anthropic',
    apiKeyEnv: `${name}_KEY`,
    baseUrlEnv: `${name}_BASE`,
    defaultBaseUrl: 'http://127.0.0.1:1',
    defaultModel: 'test-model',
    maxTokens: 1024,
  })
}

function sse(events: readonly Record<string, unknown>[]): string {
  return events
    .map((event) => `event: ${String(event['type'])}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('')
}

async function collect(iterable: AsyncIterable<unknown>): Promise<any[]> {
  const chunks: any[] = []
  for await (const chunk of iterable) chunks.push(chunk)
  return chunks
}

test('Anthropic 流：文本、工具调用、用量与结束原因', async () => {
  const body = sse([
    { type: 'message_start', message: { usage: { input_tokens: 12 } } },
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: '你' },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: '好' },
    },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'content_block_start',
      index: 1,
      content_block: { type: 'tool_use', id: 'toolu_1', name: 'read', input: {} },
    },
    {
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'input_json_delta', partial_json: '{"path":' },
    },
    {
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'input_json_delta', partial_json: '"a.txt"}' },
    },
    { type: 'content_block_stop', index: 1 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'tool_use' },
      usage: { output_tokens: 7 },
    },
    { type: 'message_stop' },
  ])

  const { server, base, captured } = await startSse(body)
  try {
    const adapter = makeAdapter(base)
    const toolSchema = {
      type: 'function',
      function: {
        name: 'read',
        description: '读取文件',
        parameters: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
        },
      },
    }
    const chunks = await collect(
      adapter.stream(
        {
          provider: 'anthropic',
          model: 'test-model',
          messages: [
            { role: 'system', content: '系统提示' },
            { role: 'user', content: '你好' },
            {
              role: 'assistant',
              content: '',
              toolCalls: [{ id: 'toolu_0', name: 'read', arguments: { path: 'a.txt' } }],
            },
            { role: 'tool', content: 'ok', toolCallId: 'toolu_0' },
          ],
          tools: [toolSchema],
        },
        SIGNAL,
      ),
    )

    assert.equal(captured.url, '/v1/messages')
    assert.equal(captured.headers?.['x-api-key'], 'test-key')
    assert.equal(captured.headers?.['anthropic-version'], '2023-06-01')
    const request = captured.body as Record<string, any>
    assert.equal(request['system'], '系统提示')
    assert.equal(request['stream'], true)
    assert.deepEqual(request['messages'], [
      { role: 'user', content: [{ type: 'text', text: '你好' }] },
      {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'toolu_0', name: 'read', input: { path: 'a.txt' } }],
      },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_0', content: 'ok' }],
      },
    ])
    assert.deepEqual(request['tools'], [
      {
        name: 'read',
        description: '读取文件',
        input_schema: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
        },
      },
    ])

    const texts = chunks.filter((chunk) => chunk.type === 'text-delta').map((chunk) => chunk.text)
    assert.deepEqual(texts, ['你', '好'])
    assert.deepEqual(
      chunks.find((chunk) => chunk.type === 'tool-call'),
      { type: 'tool-call', call: { id: 'toolu_1', name: 'read', arguments: { path: 'a.txt' } } },
    )
    assert.deepEqual(
      chunks.find((chunk) => chunk.type === 'usage'),
      { type: 'usage', inputTokens: 12, outputTokens: 7 },
    )
    assert.deepEqual(chunks.at(-1), { type: 'finish', reason: 'tool-calls' })
  } finally {
    server.close()
  }
})

test('base URL 写到 /v1 时仍然请求 /v1/messages', async () => {
  const { server, base, captured } = await startSse(sse([{ type: 'message_stop' }]))
  try {
    const adapter = makeAdapter(`${base}/v1`, 'ANTHROPIC_V1')
    await collect(
      adapter.stream(
        { provider: 'anthropic', model: 'm', messages: [{ role: 'user', content: 'hi' }] },
        SIGNAL,
      ),
    )
    assert.equal(captured.url, '/v1/messages')
  } finally {
    server.close()
  }
})

test('缺少凭据时 available 为 false，且流式调用给出结构化错误', async () => {
  delete process.env['ANTHROPIC_MISSING_KEY']
  const adapter = new AnthropicAdapter({
    provider: 'anthropic',
    apiKeyEnv: 'ANTHROPIC_MISSING_KEY',
    defaultBaseUrl: 'http://127.0.0.1:1',
    defaultModel: 'm',
  })
  assert.equal(adapter.available(), false)

  await assert.rejects(
    () => collect(adapter.stream({ provider: 'anthropic', model: 'm', messages: [] }, SIGNAL)),
    /未配置 ANTHROPIC_MISSING_KEY/,
  )
})

test('流被中途中止时先交出已知用量再抛出取消', async () => {
  // message_start 已带 input_tokens，正文流到一半被取消：已知用量不能跟着丢掉
  const first =
    `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 12 } } })}\n\n` +
    `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '半句' } })}\n\n`
  const server = createServer((req, res) => {
    res.statusCode = 200
    res.setHeader('content-type', 'text/event-stream')
    res.write(first)
    // 之后不再发任何事件，由测试主动 abort
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  try {
    const adapter = makeAdapter(`http://127.0.0.1:${port}`, 'ANTHROPIC_ABORT')
    const controller = new AbortController()
    const chunks: any[] = []
    await assert.rejects(async () => {
      for await (const chunk of adapter.stream(
        { provider: 'anthropic', model: 'm', messages: [{ role: 'user', content: 'hi' }] },
        controller.signal,
      )) {
        chunks.push(chunk)
        if (chunk.type === 'text-delta') controller.abort(new Error('取消'))
      }
    })
    const usages = chunks.filter((chunk) => chunk.type === 'usage')
    assert.equal(usages.length, 1, '用量只交一次')
    assert.deepEqual(usages[0], { type: 'usage', inputTokens: 12, outputTokens: 0 })
  } finally {
    server.closeAllConnections?.()
    server.close()
  }
})

test('HTTP 错误会把状态码带进异常信息', async () => {
  const { server, base } = await startSse('upstream boom', 500)
  try {
    const adapter = makeAdapter(base, 'ANTHROPIC_HTTP')
    await assert.rejects(
      () =>
        collect(
          adapter.stream(
            { provider: 'anthropic', model: 'm', messages: [{ role: 'user', content: 'hi' }] },
            SIGNAL,
          ),
        ),
      /HTTP 500/,
    )
  } finally {
    server.close()
  }
})

test('用户消息里的图片投影为 image/base64 内容块', () => {
  const { messages } = toAnthropicMessages([
    {
      role: 'user',
      content: [
        { type: 'text', text: '这张图是什么' },
        { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=' },
      ],
    },
  ])
  assert.deepEqual(messages, [
    {
      role: 'user',
      content: [
        { type: 'text', text: '这张图是什么' },
        {
          type: 'image',
          source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' },
        },
      ],
    },
  ])
})

test('空文本块不产出空 text 块，图片仍保留', () => {
  const { messages } = toAnthropicMessages([
    { role: 'user', content: [{ type: 'text', text: '' }, { type: 'image', mediaType: 'image/jpeg', data: 'AA==' }] },
  ])
  assert.deepEqual(messages[0]?.content, [
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AA==' } },
  ])
})
