// A bot's one notification target for a proactive message nobody addressed ("send me the results"):
// a connector plus the exact app or account it sends from. One target, or a refusal with words.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** The connectors this version can proactively reach a bot's paired owner through; others are kept
 *  on the record but refused, so a newer build's choice never becomes a guess here. */
export const BOT_NOTIFY_CONNECTORS = ['lark', 'telegram'] as const
export type BotNotifyConnector = (typeof BOT_NOTIFY_CONNECTORS)[number]

export const BOT_NOTIFY_CONNECTOR_NAMES: Record<BotNotifyConnector, string> = {
  lark: 'Feishu / Lark',
  telegram: 'Telegram'
}

/** A connector and the exact target inside it. `connector` stays any string so a record written by a
 *  newer build is read (and refused by name) instead of disappearing. */
export type BotPreferredNotify = {
  connector: string
  /** Feishu / Lark: which of the bot's apps sends, by its App ID. */
  appId?: string
  /** Telegram: which of the bot's bots sends, by its numeric bot id. */
  telegramBotId?: string
}

export const BotPreferredNotifySchema = lazyZodSchema(() =>
  z.object({
    connector: z.string().min(1).max(32),
    appId: z.string().min(1).max(128).optional(),
    telegramBotId: z.string().min(1).max(32).optional()
  })
)

export function isBotNotifyConnector(connector: string): connector is BotNotifyConnector {
  return BOT_NOTIFY_CONNECTORS.some((entry) => entry === connector)
}

export function botNotifyConnectorName(connector: string): string {
  return isBotNotifyConnector(connector) ? BOT_NOTIFY_CONNECTOR_NAMES[connector] : connector
}

/** The stable id inside a connector: an App ID, or a Telegram bot id. */
export function botNotifyTargetId(target: BotPreferredNotify): string {
  return target.connector === 'lark'
    ? (target.appId ?? '')
    : target.connector === 'telegram'
      ? (target.telegramBotId ?? '')
      : ''
}

/** How two targets are told apart when saving and comparing: connector plus its stable id. */
export function botNotifyTargetKey(target: BotPreferredNotify): string {
  return `${target.connector}:${botNotifyTargetId(target)}`
}

/** Enough of an id to tell two same-named targets apart, without printing the whole one. */
export function botNotifyIdTail(id: string): string {
  return id.length > 6 ? id.slice(-6) : id
}

/** Why a proactive notification sent nothing. */
export const BOT_NOTIFY_REFUSALS = [
  'bot_not_found',
  'empty_text',
  'none',
  'unsupported',
  'ambiguous',
  'target_gone',
  'not_paired',
  'target_disconnected',
  'connector_off',
  'send_failed'
] as const
export type BotNotifyRefusal = (typeof BOT_NOTIFY_REFUSALS)[number]

/** Where a proactive notification went, or why it sent nothing. */
export type BotNotifyResult =
  | {
      ok: true
      connector: BotNotifyConnector
      appId?: string
      telegramBotId?: string
      /** The target as a person reads it: its own name, then the platform. */
      label: string
    }
  | {
      ok: false
      refusal: BotNotifyRefusal
      /** The connector the target named, when it named one. */
      connector?: string
      connectorName?: string
      /** The target as a person reads it, when it is still known. */
      label?: string
      idTail?: string
      error?: string
      /** The connector's own words for why, when it explained more than the refusal does. */
      detail?: string
    }

/** Where the setting lives, as every refusal that a person can fix says. */
export const BOT_NOTIFY_SETTINGS_PATH = 'Settings, Bots, Connectors'

/** A refusal in words: what was true, and what to do instead. */
export function botNotifyRefusalLine(result: Extract<BotNotifyResult, { ok: false }>): string {
  const name = result.connectorName ?? 'This bot’s preferred notification connector'
  const target = result.label ? `${result.label} (${result.idTail ?? ''})` : name
  const where = `${BOT_NOTIFY_SETTINGS_PATH}, in “Preferred notification connector”`
  switch (result.refusal) {
    case 'bot_not_found':
      return 'This chat’s bot is gone, so nothing was sent.'
    case 'empty_text':
      return 'The text is empty, so nothing was sent.'
    case 'none':
      return `This bot has no preferred notification connector yet, so nothing was sent. Choose one in ${where}.`
    case 'unsupported':
      return `${name} can’t be reached by this version of Orca, so nothing was sent. Choose Feishu / Lark or Telegram in ${where}.`
    case 'ambiguous':
      return `This bot’s preferred notification connector doesn’t name which ${name} target sends, so nothing was sent. Choose one in ${where}.`
    case 'target_gone':
      return `${target} is no longer connected to this bot, so nothing was sent. Choose another target in ${where}.`
    case 'not_paired':
      return `${target} has no paired owner yet, so nothing was sent. Message it from the owner’s account, send the pairing code it gives, and try again.`
    case 'target_disconnected':
      return `${target} is disconnected — its service rejected the saved credentials — so nothing was sent. Reconnect it, then try again.`
    case 'connector_off':
      return `${name} is off on this computer, so nothing was sent.`
    case 'send_failed':
      // No "nothing was sent": the service may have taken part of a long answer.
      return `${name} didn’t accept the message${result.error ? `: ${result.error}` : '.'}`
  }
}
/** A refusal in words, preferring the connector's own when it explained the send itself. */
export function botNotifyRefusalWords(result: Extract<BotNotifyResult, { ok: false }>): string {
  return result.refusal === 'send_failed' && result.detail
    ? result.detail
    : botNotifyRefusalLine(result)
}

/** The line `orca bot notify` and a run's note both show. */
export function botNotifyResultLine(result: BotNotifyResult): string {
  if (!result.ok) {
    return botNotifyRefusalWords(result)
  }
  return `Sent to ${result.label} on ${botNotifyConnectorName(result.connector)}.`
}
