import { createSummaryModel } from '@chatbox/core/application/context'
import { isExpectedGenerationError } from '@shared/models/error-classification'
import * as promptFormat from '@shared/prompts'
import type { Language, Message, ModelProvider, SessionSettings, Settings } from '@shared/types'
import { createModel } from '@/adapters'
import { languageNameMap } from '@/i18n/locales'
import { convertToModelMessages } from '@/packages/model-calls/message-utils'
import { settingsStore } from '@/stores/settingsStore'
import { reportError } from '@/utils/sentry'

export interface SummaryGeneratorOptions {
  messages: Message[]
  language?: Language
  sessionSettings?: SessionSettings
  prompt?: string
}

export interface SummaryResult {
  success: boolean
  summary?: string
  error?: Error
}

/** 构建摘要模型配置：优先使用当前会话模型，其次回退全局默认对话模型 */
function buildModelSettings(globalSettings: Settings, sessionSettings?: SessionSettings): SessionSettings & Settings {
  if (sessionSettings?.provider && sessionSettings?.modelId) {
    return {
      ...globalSettings,
      ...sessionSettings,
    }
  }

  if (globalSettings.defaultChatModel?.provider && globalSettings.defaultChatModel?.model) {
    return {
      ...globalSettings,
      ...sessionSettings,
      provider: globalSettings.defaultChatModel.provider as ModelProvider,
      modelId: globalSettings.defaultChatModel.model,
    }
  }

  return {
    ...globalSettings,
    ...sessionSettings,
  }
}

export interface StreamingSummaryOptions extends SummaryGeneratorOptions {
  sessionId: string
  summaryAllowanceTokens?: number
  onStreamUpdate?: (text: string) => void
  abortSignal?: AbortSignal
}

export async function generateSummaryWithStream(options: StreamingSummaryOptions): Promise<SummaryResult> {
  const { sessionId, messages, sessionSettings, onStreamUpdate } = options

  if (messages.length === 0) {
    return { success: true, summary: '' }
  }

  const globalSettings = settingsStore.getState().getSettings()
  const language = options.language ?? globalSettings.language
  const languageName = languageNameMap[language]

  const settings = buildModelSettings(globalSettings, sessionSettings)

  try {
    const { model, providerOptions } = await createSummaryModel(settings, createModel)

    const promptMessages = promptFormat.summarizeConversation(messages, languageName, options.prompt)
    const coreMessages = await convertToModelMessages(promptMessages, { modelSupportVision: model.isSupportVision() })

    const result = await model.chat(coreMessages, {
      sessionId,
      signal: options.abortSignal,
      providerOptions,
      onResultChange: (data) => {
        if (data.contentParts && onStreamUpdate) {
          const newText = data.contentParts
            .filter((c) => c.type === 'text')
            .map((c) => c.text)
            .join('')
          onStreamUpdate(newText)
        }
      },
    })

    const summary =
      result.contentParts
        ?.filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('') ?? ''

    const cleanedSummary = summary.replace(/<think>.*?<\/think>/gs, '').trim()

    return { success: true, summary: cleanedSummary }
  } catch (e: unknown) {
    if (!isExpectedGenerationError(e)) {
      reportError(e, {
        domain: 'ai-generation',
        operation: 'generate_summary_stream',
      })
    }

    return {
      success: false,
      error: e instanceof Error ? e : new Error(String(e)),
    }
  }
}
