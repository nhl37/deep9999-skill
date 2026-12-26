import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (url) => readFileSync(new URL(url, import.meta.url), 'utf8')

function extractPrompt(markdown) {
  const start = markdown.indexOf('> 局部改文件，只写改动片段。')
  assert.notEqual(start, -1, '缺少协议说明引用块')
  const end = markdown.indexOf('\n', start)
  return markdown.slice(start + 2, end).trim()
}

test('补丁协议说明在 references 中完整保留', () => {
  const protocol = read('../references/patch-protocol.md')
  const prompt = extractPrompt(protocol)
  assert.match(prompt, /old_start \+ old_end \+ new_text/)
  assert.match(prompt, /old_end 不能是 old_start 的子串\/后缀/)
  assert.match(prompt, /old_start 只写开头，old_end 只写结尾/)
  assert.doesNotMatch(prompt, /传空字符串/)
})

test('补丁协议与本地诊断文案在仓库内完整一致', () => {
  const protocol = read('../references/patch-protocol.md')
  const skillPatch = read('../scripts/lib/patch.mjs')

  assert.match(protocol, /old_end 不能是 old_start 的子串\/后缀/)
  assert.match(protocol, /old_start 只写开头，old_end 只写结尾/)
  assert.match(skillPatch, /兼容 AI 把 old_end 写成 old_start 的子串\/后缀/)
  assert.match(skillPatch, /old_end 完全落在 old_start 内/)
  assert.match(skillPatch, /diagnosePatchMiss/)
  assert.match(skillPatch, /formatDiagnosisMiss/)
  assert.match(skillPatch, /行尾空白写法不同/)
})
