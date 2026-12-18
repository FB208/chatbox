import type { Message } from '@shared/types'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { chatMock, createModelMock, globalSettings } = vi.hoisted(() => ({
  chatMock: vi.fn(),
  createModelMock: vi.fn(),
  globalSettings: {} as Record<string, unknown>,
}))

vi.mock('@/adapters', () => ({ createModel: createModelMock }))
vi.mock('@/i18n/locales', () => ({ languageNameMap: { en: 'English' } }))
vi.mock('@/packages/model-calls/message-utils', () => ({
  convertToModelMessages: vi.fn(async () => [{ role: 'user', content: 'Summarize' }]),
}))
vi.mock('@shared/prompts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/prompts')>()
  return { ...actual, summarizeConversation: vi.fn(actual.summarizeConversation) }
})
vi.mock('@/stores/settingActions', () => ({ getRemoteConfig: vi.fn(() => ({})) }))
vi.mock('@/stores/settingsStore', () => ({
  settingsStore: {
    getState: () => ({
      getSettings: () => ({
        language: 'en',
        defaultChatModel: { provider: 'openai', model: 'gpt-4.1' },
        ...globalSettings,
      }),
    }),
  },
}))
vi.mock('@/utils/sentry', () => ({ reportError: vi.fn() }))

import { summarizeConversation } from '@shared/prompts'
import { generateSummaryWithStream } from './summary-generator'

describe('generateSummaryWithStream', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    for (const key of Object.keys(globalSettings)) delete globalSettings[key]
    chatMock.mockResolvedValue({ contentParts: [{ type: 'text', text: 'Summary' }] })
    createModelMock.mockImplementation(async (settings: { modelId?: string }) => ({
      modelId: settings.modelId,
      isSupportVision: () => false,
      chat: chatMock,
    }))
  })

  it('passes the custom prompt to the conversation formatter', async () => {
    const messages: Message[] = [{ id: 'u1', role: 'user', contentParts: [{ type: 'text', text: 'Conversation' }] }]
    await generateSummaryWithStream({ sessionId: 's1', messages, language: 'en', prompt: 'Keep all decisions.' })
    expect(summarizeConversation).toHaveBeenCalledWith(messages, 'English', 'Keep all decisions.')
  })

  it('passes the owning session id to the model request', async () => {
    const messages: Message[] = [{ id: 'user-1', role: 'user', contentParts: [{ type: 'text', text: 'Conversation' }] }]

    await expect(
      generateSummaryWithStream({ sessionId: 'session-1', messages, language: 'en' })
    ).resolves.toMatchObject({ success: true, summary: 'Summary' })

    expect(chatMock).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ sessionId: 'session-1' }))
  })

  it('follows the current session reasoning settings and keeps maxTokens uncapped', async () => {
    const messages: Message[] = [{ id: 'user-1', role: 'user', contentParts: [{ type: 'text', text: 'Conversation' }] }]
    const sessionReasoning = { openai: { reasoningEffort: 'high' as const } }

    await generateSummaryWithStream({
      sessionId: 'session-1',
      messages,
      language: 'en',
      sessionSettings: {
        provider: 'openai',
        modelId: 'gpt-5',
        maxTokens: 32_000,
        providerOptionsByModel: { 'openai:gpt-5': sessionReasoning },
      },
    })

    expect(createModelMock).toHaveBeenLastCalledWith(expect.objectContaining({ modelId: 'gpt-5', maxTokens: 32_000 }))
    expect(chatMock).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ providerOptions: sessionReasoning }))
  })

  it('prefers the current session model over threadNamingModel', async () => {
    Object.assign(globalSettings, {
      threadNamingModel: { provider: 'ollama', model: 'small-namer' },
    })
    const messages: Message[] = [{ id: 'user-1', role: 'user', contentParts: [{ type: 'text', text: 'Conversation' }] }]

    await generateSummaryWithStream({
      sessionId: 'session-1',
      messages,
      language: 'en',
      sessionSettings: { provider: 'openai', modelId: 'gpt-4.1' },
    })

    expect(createModelMock).toHaveBeenLastCalledWith(expect.objectContaining({ provider: 'openai', modelId: 'gpt-4.1' }))
  })
})
