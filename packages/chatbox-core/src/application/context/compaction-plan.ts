import type { SessionContextSource } from '../../ports/session-context-source'
import type { Message } from '../../types'
import {
  findCompactionBoundaryPreservingRecentTurns,
  findLastCompactionBoundaryMessage,
} from './compaction-boundary'
import type { CompactionCoverage, CompactionRequest, CompactionServiceResult } from './compaction-types'

export interface CompactionPlan {
  messages: Message[]
  coverage: CompactionCoverage
  threadId: string
  pathMessageIds: readonly string[]
}

export async function createCompactionPlan(
  source: SessionContextSource,
  request: CompactionRequest,
  selectContext: (source: SessionContextSource, pendingMessage?: Message) => Message[] | Promise<Message[]>
): Promise<
  { status: 'ready'; plan: CompactionPlan } | Extract<CompactionServiceResult, { status: 'skipped' | 'failed' }>
> {
  if (request.kind === 'generation') {
    const target = source.targetMessage
    const firstTool = target?.contentParts.find((part) => part.type === 'tool-call')
    if (!target?.generating || target.role !== 'assistant' || firstTool?.toolCallId !== request.retainedToolCallId)
      return { status: 'skipped', reason: 'stale_path' }
  }
  if (request.kind === 'targeted') {
    const target = source.targetMessage
    // A summary already standing right after the target covers the same prefix.
    if (
      !target ||
      target.id !== request.targetMessageId ||
      target.generating ||
      target.isSummary ||
      target.role === 'system' ||
      source.compactionPoints.some((point) => point.boundaryMessageId === target.id)
    )
      return { status: 'skipped', reason: 'stale_path' }
  }
  const context = await selectContext(source, request.kind === 'automatic' ? request.pendingMessage : undefined)
  const lastEligible = findLastCompactionBoundaryMessage(context)
  const boundary =
    request.kind === 'automatic' || request.kind === 'manual'
      ? findCompactionBoundaryPreservingRecentTurns(context)
      : lastEligible
  if (!boundary) return { status: 'failed', failure: { code: 'no_messages', message: 'No messages to compact' } }
  // The target must close the summarized window itself; a filtered target (a failed reply) has no compaction point.
  if (request.kind === 'targeted' && boundary.id !== request.targetMessageId)
    return { status: 'skipped', reason: 'stale_path' }
  if (!source.pathMessageIds) throw new Error('Compaction requires the causal path identities')
  const boundaryIndex = context.findIndex((message) => message.id === boundary.id)
  const isPartialPrefix = lastEligible !== undefined && boundary.id !== lastEligible.id
  const pathEnd = isPartialPrefix ? source.pathMessageIds.indexOf(boundary.id) : source.pathMessageIds.length - 1
  if (pathEnd === -1) throw new Error('Compaction boundary is outside its causal path')
  return {
    status: 'ready',
    plan: {
      messages: context.slice(0, boundaryIndex + 1),
      coverage:
        request.kind === 'generation'
          ? { ...request, boundaryMessageId: boundary.id }
          : {
              kind: request.kind === 'targeted' || isPartialPrefix ? 'targeted' : 'conversation',
              boundaryMessageId: boundary.id,
            },
      threadId: source.thread.threadId,
      pathMessageIds: isPartialPrefix ? source.pathMessageIds.slice(0, pathEnd + 1) : source.pathMessageIds,
    },
  }
}
