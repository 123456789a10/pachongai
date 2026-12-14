import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { OpenAiCompatibleAdapter, toWireMessage } from '@coridis/llm-openai-compatible'

const SIGNAL = new AbortController().signal

/** 起一个只会返回固定 SSE 的本地服务。 */
async function startSse(body: string, status = 200) {
  const server = createServer((req, res) => {
    if (req.url !== '/chat/completions') {
      res.statusCode = 404
      res.end()
      return
    }
    res.statusCode = status
    res.setHeader('content-type', 'text/event-stream')
    res.end(body)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return { server, base: `http://127.0.0.1:${port}` }
}

function makeAdapter(base: string) {
  process.env['OC_TEST_KEY'] = 'test-key'
  process.env['OC_TEST_BASE'] = base
  return new OpenAiCompatibleAdapter({
    provider: 'oc',
    apiKeyEnv: 'OC_TEST_KEY',
    baseUrlEnv: 'OC_TEST_BASE',
    defaultBaseUrl: 'http://127.0.0.1:1',
    defaultModel: 'test-model',
    maxTokens: 1024,
  })
}

async function collect(iterable) {
  const chunks = []
  for await (const chunk of iterable) chunks.push(chunk)
  return chunks
}

test('文本增量、分片工具调用、用量与结束原因都能正确产出', async () => {
  const frames = [
    { choices: [{ delta: { content: '你' } }] },
    { choices: [{ delta: { content: '好' } }] },
    {
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, id: 'c1', function: { name: 'read', arguments: '{"path":' } }],
          },
        },
      ],
    },
    {
      choices: [
        {
          delta: { tool_calls: [{ index: 0, function: { arguments: '"a.txt"}' } }] },
          finish_reason: 'tool_calls',
        },
      ],
    },
    { usage: { prompt_tokens: 10, completion_tokens: 5 } },
  ]
    .map((frame) => `data: ${JSON.stringify(frame)}\n\n`)
    .join('')

  const { server, base } = await startSse(`${frames}data: [DONE]\n\n`)
  try {
    const adapter = makeAdapter(base)
    assert.equal(adapter.available(), true)

    const chunks = await collect(
      adapter.stream({ provider: 'oc', model: 'test-model', messages: [{ role: 'user', content: 'hi' }] }, SIGNAL),
    )

    const texts = chunks.filter((chunk) => chunk.type === 'text-delta').map((chunk) => chunk.text)
    assert.deepEqual(texts, ['你', '好'])

    const calls = chunks.filter((chunk) => chunk.type === 'tool-call')
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0].call, { id: 'c1', name: 'read', arguments: { path: 'a.txt' } })

    const usage = chunks.find((chunk) => chunk.type === 'usage')
    assert.deepEqual(usage, { type: 'usage', inputTokens: 10, outputTokens: 5 })

    assert.deepEqual(chunks.at(-1), { type: 'finish', reason: 'tool-calls' })
  } finally {
    server.close()
  }
})

test('末行没有换行结尾时最后一条正文也不丢', async () => {
  // 有些网关把最后一条 data 帧直接接在流尾，没有 `\n\n`
  const body =
    `data: ${JSON.stringify({ choices: [{ delta: { content: '前半' } }] })}\n\n` +
    `data: ${JSON.stringify({ choices: [{ delta: { content: '后半' }, finish_reason: 'stop' }] })}`

  const { server, base } = await startSse(body)
  try {
    const chunks = await collect(
      makeAdapter(base).stream(
        { provider: 'oc', model: 'test-model', messages: [{ role: 'user', content: 'hi' }] },
        SIGNAL,
      ),
    )
    const texts = chunks.filter((chunk) => chunk.type === 'text-delta').map((chunk) => chunk.text)
    assert.deepEqual(texts, ['前半', '后半'])
    assert.deepEqual(chunks.at(-1), { type: 'finish', reason: 'stop' })
  } finally {
    server.close()
  }
})

test('缺少凭据时 available 为 false，且流式调用给出结构化错误', async () => {
  delete process.env['OC_MISSING_KEY']
  const adapter = new OpenAiCompatibleAdapter({
    provider: 'bare',
    apiKeyEnv: 'OC_MISSING_KEY',
    defaultBaseUrl: 'http://127.0.0.1:1',
    defaultModel: 'm',
  })
  assert.equal(adapter.available(), false)

  const iterator = adapter.stream({ provider: 'bare', model: 'm', messages: [] }, SIGNAL)
  await assert.rejects(async () => {
    for await (const _chunk of iterator) void _chunk
  }, /未配置 OC_MISSING_KEY/)
})

test('HTTP 错误会把状态码带进异常信息', async () => {
  const { server, base } = await startSse('upstream boom', 500)
  try {
    const adapter = makeAdapter(base)
    await assert.rejects(
      () =>
        collect(
          adapter.stream({ provider: 'oc', model: 'm', messages: [{ role: 'user', content: 'hi' }] }, SIGNAL),
        ),
      /HTTP 500/,
    )
  } finally {
    server.close()
  }
})

test('用户消息里的图片投影为 image_url data URL', () => {
  const wire = toWireMessage({
    role: 'user',
    content: [
      { type: 'text', text: '看图' },
      { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=' },
    ],
  })
  assert.deepEqual(wire, {
    role: 'user',
    content: [
      { type: 'text', text: '看图' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
    ],
  })
})

test('纯文本消息仍按字符串发送', () => {
  assert.deepEqual(toWireMessage({ role: 'user', content: '你好' }), { role: 'user', content: '你好' })
})

/** 起一个返回完整 JSON（非 SSE）的服务，模拟评测平台网关。 */
async function startJson(payload: unknown, status = 200) {
  const server = createServer((req, res) => {
    res.statusCode = status
    res.setHeader("content-type", "application/json")
    res.end(JSON.stringify(payload))
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address()
  return { server, base: `http://127.0.0.1:${port}` }
}

test("完整 JSON 响应也能取出正文", async () => {
  const { server, base } = await startJson({
    choices: [{ message: { role: "assistant", content: "非流式的回复" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 12, completion_tokens: 3 },
  })
  try {
    const chunks = await collect(makeAdapter(base).stream({ messages: [{ role: "user", content: "hi" }] }, SIGNAL))
    const text = chunks.filter((c) => c.type === "text-delta").map((c) => c.text).join("")
    assert.equal(text, "非流式的回复")
    assert.equal(chunks.at(-1)?.type, "finish")
    assert.equal(chunks.at(-1)?.reason, "stop")
  } finally {
    server.close()
  }
})

test("完整 JSON 里的 tool_calls 会被还原成工具调用", async () => {
  const { server, base } = await startJson({
    choices: [{
      message: {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "call_a", function: { name: "web_search", arguments: "{\"queries\":[\"甲\"]}" } }],
      },
      finish_reason: "tool_calls",
    }],
  })
  try {
    const chunks = await collect(makeAdapter(base).stream({ messages: [{ role: "user", content: "hi" }] }, SIGNAL))
    const call = chunks.find((c) => c.type === "tool-call")
    assert.equal(call?.call.name, "web_search")
    assert.deepEqual(call?.call.arguments, { queries: ["甲"] })
    assert.equal(chunks.at(-1)?.reason, "tool-calls")
  } finally {
    server.close()
  }
})
