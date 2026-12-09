import { test } from "node:test"
import assert from "node:assert/strict"
import { summarizeArgs, formatToolStart, formatToolEnd } from "../apps/cli/src/trace.ts"

const plain = (text: string): string => text.replace(/\u001b\[[0-9;]*m/g, "")

test("html_extract 的摘要不包含正文", () => {
  const summary = summarizeArgs("html_extract", {
    html: `<a href="/list/1.html">动作片</a>`.repeat(200),
    item_selector: "a",
    fields: { t: "a", h: "@href" },
  })
  assert.ok(!summary.includes("<a href"), "不应把 HTML 正文带进轨迹")
  assert.equal(summary, "a · t/h")
})

test("web_search 摘要用竖线连接多个检索词", () => {
  assert.equal(summarizeArgs("web_search", { queries: ["甲", "乙"] }), "甲 | 乙")
})

test("工具开始行固定为一行，不因长参数折行", () => {
  const lines = formatToolStart({
    id: "1",
    name: "web_fetch",
    args: { url: `https://example.com/${"a".repeat(300)}` },
  })
  assert.equal(lines.length, 1)
  assert.ok(plain(lines[0]!).includes("◐"))
})

test("结束行在覆盖模式下带回退一行的转义", () => {
  const tool = { id: "2", name: "web_search", args: {}, durationMs: 700, isError: false }
  assert.ok(formatToolEnd(tool, true)[0]!.startsWith("\u001b[1A"))
  assert.ok(!formatToolEnd(tool, false)[0]!.startsWith("\u001b[1A"))
})
