import type { Message, MessageContentToolCallPart } from '../types'
import { estimateToolCallPartTokens } from './tool-tokens'

/** 第一层轻度瘦身默认保留完整工具输出的最近对话轮数 */
export const STALE_TOOL_RESULT_KEEP_RECENT_TURNS = 2

/** 单条旧工具输出超过此字符数时才折叠为占位说明 */
export const STALE_TOOL_RESULT_MIN_CHARS = 500

export interface PruneStaleToolResultsOptions {
  /** 保留完整工具输出的最近对话轮数（按 user 消息划分），默认 2 */
  keepRecentTurns?: number
  /** 触发折叠的最小结果字符数，默认 500 */
  minChars?: number
}

/** 序列化工具结果以获取其字符长度 */
function measureResultLength(value: unknown): number {
  if (value == null) return 0
  if (typeof value === 'string') return value.length
  return JSON.stringify(value)?.length ?? 0
}

/** 计算保留完整工具输出的起始消息下标（倒数第 keepRecentTurns 条非系统、非摘要 user 消息） */
function findRecentTurnsStartIndex(messages: Message[], keepRecentTurns: number): number {
  let seenUserTurns = 0
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message.role === 'user' && !message.isSummary) {
      seenUserTurns += 1
      if (seenUserTurns >= keepRecentTurns) {
        return index
      }
    }
  }
  return 0
}

/** 将超长的旧工具调用结果折叠为紧凑占位对象（不修改原对象） */
function foldToolCallPart(part: MessageContentToolCallPart, minChars: number): MessageContentToolCallPart | null {
  if (part.state !== 'result' && part.state !== 'error') return null
  const rawLength = measureResultLength(part.result)
  if (rawLength <= minChars) return null

  return {
    ...part,
    resultStorageKey: undefined,
    result: {
      _omitted: true,
      toolName: part.toolName,
      originalLength: rawLength,
      note: `Earlier tool output omitted to preserve conversation context (${rawLength} chars).`,
      ...(part.resultStorageKey ? { fullResultFileKey: part.resultStorageKey } : {}),
    },
  }
}

/**
 * 第一层上下文瘦身：折叠较早轮次的大体积工具调用输出，保留对话文字原文与最近几轮完整工具输出。
 * 返回浅拷贝数组，不修改持久化消息对象。
 */
export function pruneStaleToolResults(messages: Message[], options: PruneStaleToolResultsOptions = {}): Message[] {
  const keepRecentTurns = options.keepRecentTurns ?? STALE_TOOL_RESULT_KEEP_RECENT_TURNS
  const minChars = options.minChars ?? STALE_TOOL_RESULT_MIN_CHARS
  const keepFromIndex = findRecentTurnsStartIndex(messages, keepRecentTurns)
  if (keepFromIndex <= 0) return messages

  let anyChanged = false
  const result = messages.map((message, index) => {
    if (index >= keepFromIndex || message.role !== 'assistant' || !message.contentParts?.length) {
      return message
    }
    let messageChanged = false
    const nextParts = message.contentParts.map((part) => {
      if (part.type !== 'tool-call') return part
      const folded = foldToolCallPart(part, minChars)
      if (!folded) return part
      messageChanged = true
      return folded
    })
    if (!messageChanged) return message
    anyChanged = true
    return { ...message, contentParts: nextParts }
  })

  return anyChanged ? result : messages
}

/** 估算对消息列表执行第一层旧工具折叠后可节省的 Token 数 */
export function estimatePrunedToolTokensSaved(
  messages: Message[],
  options: PruneStaleToolResultsOptions = {}
): number {
  const keepRecentTurns = options.keepRecentTurns ?? STALE_TOOL_RESULT_KEEP_RECENT_TURNS
  const minChars = options.minChars ?? STALE_TOOL_RESULT_MIN_CHARS
  const keepFromIndex = findRecentTurnsStartIndex(messages, keepRecentTurns)
  if (keepFromIndex <= 0) return 0

  let saved = 0
  for (let index = 0; index < keepFromIndex; index += 1) {
    const message = messages[index]
    if (message.role !== 'assistant' || !message.contentParts?.length) continue
    for (const part of message.contentParts) {
      if (part.type !== 'tool-call') continue
      const folded = foldToolCallPart(part, minChars)
      if (!folded) continue
      const delta = estimateToolCallPartTokens(part) - estimateToolCallPartTokens(folded)
      if (delta > 0) saved += delta
    }
  }
  return saved
}
