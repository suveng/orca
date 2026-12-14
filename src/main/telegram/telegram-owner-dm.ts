// A proactive message to a Telegram bot's paired owner: the credential's owner id, whose private chat
// is that user's own by Telegram's rule. Nothing goes to a group, a topic, or anyone else, and the
// owner is read again here, so a pair cleared meanwhile sends nothing.
import type { TelegramOwnerDmPostResult } from '../../shared/connector-bot-telegram-contract'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { telegramConversationExternalId } from './telegram-addressing'
import { deliverTelegramAnswer } from './telegram-bridge-delivery'
import type { TelegramBotCredential } from './telegram-credential-store'
import type { TelegramStateStore } from './telegram-state-store'
import { redactTelegramTokenFromText } from './telegram-api-types'

export type TelegramOwnerDmDeps = {
  /** The credential as it is now; null when this bot is not connected on this computer. */
  credential: TelegramBotCredential | null
  /** The live client for it; null while the connector is off or still starting. */
  client: TelegramBotApiClient | null
  stateStore: TelegramStateStore
  /** The bot's own name, as the file it may attach is filed under. */
  botName: string
}

/** Sends one message to the owner's DM with this bot, in the chat they paired in. */
export async function postTelegramOwnerDm(
  deps: TelegramOwnerDmDeps,
  input: { botId: string; text: string }
): Promise<TelegramOwnerDmPostResult> {
  const text = input.text.trim()
  if (!text) {
    return { ok: false, refusal: 'empty_text' }
  }
  const { credential } = deps
  // The credential names the bot it belongs to; another bot's is not this destination.
  if (!credential || credential.botId !== input.botId) {
    return { ok: false, refusal: 'target_gone' }
  }
  if (!deps.client) {
    return { ok: false, refusal: 'connector_off' }
  }
  if (!credential.ownerUserId) {
    return { ok: false, refusal: 'not_paired' }
  }
  const chatId = Number(credential.ownerUserId)
  if (!Number.isSafeInteger(chatId) || chatId <= 0) {
    return { ok: false, refusal: 'target_gone' }
  }
  const target = { telegramBotId: credential.telegramBotId, chatId, kind: 'dm' as const }
  try {
    await deliverTelegramAnswer({
      client: deps.client,
      stateStore: deps.stateStore,
      externalId: telegramConversationExternalId(target),
      target,
      markdown: text,
      botName: deps.botName
    })
    return { ok: true, chatId }
  } catch (error) {
    return {
      ok: false,
      refusal: 'send_failed',
      error: redactTelegramTokenFromText(error instanceof Error ? error.message : String(error))
    }
  }
}
