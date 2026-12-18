import { describe, expect, it } from 'vitest'
import type { Message } from '../types'
import { estimatePrunedToolTokensSaved, pruneStaleToolResults } from './tool-pruning'

function toolAssistantMessage(id: string, result: string, storageKey?: string): Message {
  return {
    id,
    role: 'assistant',
    contentParts: [
      {
        type: 'tool-call',
        state: 'result',
        toolCallId: `call-${id}`,
        toolName: 'read_file',
        args: { path: 'src/app.ts' },
        result,
        ...(storageKey ? { resultStorageKey: storageKey } : {}),
      },
      { type: 'text', text: `reply-${id}` },
    ],
  }
}

describe('pruneStaleToolResults', () => {
  it('folds large tool results older than the recent 2 turns while keeping recent turns and conversation text intact', () => {
    const bigOutput = 'x'.repeat(2000)
    const messages: Message[] = [
      { id: 'u1', role: 'user', contentParts: [{ type: 'text', text: 'turn 1' }] },
      toolAssistantMessage('a1', bigOutput, 'blob:old-tool'),
      { id: 'u2', role: 'user', contentParts: [{ type: 'text', text: 'turn 2' }] },
      toolAssistantMessage('a2', bigOutput),
      { id: 'u3', role: 'user', contentParts: [{ type: 'text', text: 'turn 3' }] },
      toolAssistantMessage('a3', bigOutput),
    ]

    const pruned = pruneStaleToolResults(messages)

    // 第一轮（a1）被折叠，但不修改原始消息对象，且保留了文本与文件引用
    const prunedA1Tool = pruned[1].contentParts[0]
    expect(prunedA1Tool.type === 'tool-call' && prunedA1Tool.result).toMatchObject({
      _omitted: true,
      toolName: 'read_file',
      originalLength: 2000,
      fullResultFileKey: 'blob:old-tool',
    })
    expect(pruned[1].contentParts[1]).toEqual({ type: 'text', text: 'reply-a1' })
    expect(messages[1].contentParts[0].type === 'tool-call' && messages[1].contentParts[0].result).toBe(bigOutput)

    // 最近 2 轮（u2/a2 与 u3/a3）的工具输出保持原样
    expect(pruned[3]).toBe(messages[3])
    expect(pruned[5]).toBe(messages[5])
    expect(estimatePrunedToolTokensSaved(messages)).toBeGreaterThan(300)
  })

  it('leaves short historical tool results untouched', () => {
    const messages: Message[] = [
      { id: 'u1', role: 'user', contentParts: [{ type: 'text', text: 'turn 1' }] },
      toolAssistantMessage('a1', 'short output'),
      { id: 'u2', role: 'user', contentParts: [{ type: 'text', text: 'turn 2' }] },
      toolAssistantMessage('a2', 'short output'),
      { id: 'u3', role: 'user', contentParts: [{ type: 'text', text: 'turn 3' }] },
    ]

    expect(pruneStaleToolResults(messages)).toBe(messages)
    expect(estimatePrunedToolTokensSaved(messages)).toBe(0)
  })
})
