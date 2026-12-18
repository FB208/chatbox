import { isContextEligibleMessage } from '@shared/context/message-eligibility'
import type { Message } from '../../types'

/** 常规会话压缩默认保留的最近对话轮数（按 user 消息划分） */
export const COMPACTION_KEEP_RECENT_TURNS = 10

/**
 * Find the last non-summary message that survives context eligibility filters.
 * Keep this predicate aligned with shared context building. System messages are
 * never boundaries: they are re-prepended to context after compaction, so a
 * summary "covering" only a system prompt would add noise without removing
 * anything.
 */
export function findLastCompactionBoundaryMessage(messages: Message[]): Message | undefined {
  return messages.findLast(isCompactionBoundaryMessage)
}

/**
 * 查找保留最近 N 轮完整对话后的压缩边界消息。
 * - 总轮数 > keepRecentTurns：保留最近 keepRecentTurns 轮，压更早历史；
 * - 总轮数在 2..keepRecentTurns 之间：退让保留一半轮数（向下取整），确保能腾出空间；
 * - 仅剩 1 轮或更少时：退回最后一条可压缩消息。
 */
export function findCompactionBoundaryPreservingRecentTurns(
  messages: Message[],
  keepRecentTurns = COMPACTION_KEEP_RECENT_TURNS
): Message | undefined {
  const userTurnIndexes: number[] = []
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (isCompactionBoundaryMessage(message) && message.role === 'user') {
      userTurnIndexes.push(index)
    }
  }

  if (userTurnIndexes.length >= 2) {
    const effectiveKeep =
      userTurnIndexes.length > keepRecentTurns ? keepRecentTurns : Math.floor(userTurnIndexes.length / 2)
    const keepStartIndex = userTurnIndexes[userTurnIndexes.length - effectiveKeep]
    const boundary = findLastCompactionBoundaryMessage(messages.slice(0, keepStartIndex))
    if (boundary) return boundary
  }

  return findLastCompactionBoundaryMessage(messages)
}

export function isCompactionBoundaryMessage(message: Message): boolean {
  return isContextEligibleMessage(message) && !message.isSummary && message.role !== 'system'
}
