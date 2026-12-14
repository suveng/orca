// The one place a bot's proactive notification leaves: the target it saved, proven bound and paired
// now, or nothing at all. `orca bot notify` and an automation's preferred-notification result both
// come through here, so no caller falls back to another connector, another app or a broadcast.
import type { Bot } from '../../shared/bot-types'
import {
  botNotifyBindingsOf,
  botNotifyConnectorName,
  botNotifySupport,
  isBotNotifyConnector,
  resolveBotNotifyTarget,
  type BotNotifyResult,
  type BotPreferredNotify
} from '../../shared/bots/bot-preferred-notify'
import { larkOwnerDmRefusalLine } from '../../shared/connector-bot-lark-contract'
import { larkOwnerPostUuid } from '../lark/lark-owner-dm'
import { postTelegramOwnerDm } from '../telegram/telegram-owner-dm'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

/** What one connector's owner-DM sender answers; it re-checks the target itself before sending. */
export type BotNotifySendResult =
  | { ok: true }
  | { ok: false; refusal?: string; error?: string; detail?: string }

/** Everything a proactive notification needs from the host, resolved at the moment of sending. */
export type BotNotifyDelivery = {
  /** Whether the connector is on and able to send on this computer now. */
  connectorOn: (connector: string) => Promise<boolean>
  /** Whether that exact app or bot has a paired owner right now. */
  paired: (target: BotPreferredNotify) => Promise<boolean>
  /** Whether its service still accepts it, when the host can tell (a rejected credential cannot post). */
  usable?: (target: BotPreferredNotify) => Promise<boolean>
  /** Posts to the proven owner DM through Feishu / Lark. */
  postLark: (input: {
    botId: string
    appId: string
    text: string
    uuid?: string
  }) => Promise<BotNotifySendResult>
  /** Posts to the proven owner DM through Telegram. */
  postTelegram: (input: {
    botId: string
    botName: string
    telegramBotId: string
    text: string
  }) => Promise<BotNotifySendResult>
}

export type BotNotifyInput = {
  botId: string
  text: string
  /** Ties a retry to the same delivery where the connector supports it (Feishu's uuid). */
  uuid?: string
}

const refuse = (
  refusal: Extract<BotNotifyResult, { ok: false }>['refusal'],
  extra: Omit<Extract<BotNotifyResult, { ok: false }>, 'ok' | 'refusal'> = {}
): BotNotifyResult => ({ ok: false, refusal, ...extra })

/** Sends one proactive message to the bot's one notification target, or says why nothing was sent. */
export async function postToPreferredNotify(
  deps: BotNotifyDelivery,
  input: BotNotifyInput,
  bots: () => readonly Bot[]
): Promise<BotNotifyResult> {
  const text = input.text.trim()
  if (!text) {
    return refuse('empty_text')
  }
  const bot = bots().find((entry) => entry.id === input.botId)
  if (!bot) {
    return refuse('bot_not_found')
  }
  const target = bot.preferredNotify
  // Both facts are read for the one target before resolving, so a target whose connector was switched
  // off or whose owner was unpaired meanwhile sends nothing.
  const [paired, connectorOn, usable] = target
    ? await Promise.all([
        deps.paired(target).catch(() => false),
        deps.connectorOn(target.connector).catch(() => false),
        deps.usable?.(target).catch(() => true) ?? true
      ])
    : [false, false, true]
  const resolution = resolveBotNotifyTarget(bot, {
    connectorOn: () => connectorOn,
    paired: () => paired,
    usable: () => usable
  })
  if (!resolution.ok) {
    return {
      ok: false,
      refusal: resolution.refusal,
      ...(resolution.connector ? { connector: resolution.connector } : {}),
      ...(resolution.connectorName ? { connectorName: resolution.connectorName } : {}),
      ...(resolution.label ? { label: resolution.label } : {}),
      ...(resolution.idTail ? { idTail: resolution.idTail } : {})
    }
  }
  const { binding } = resolution
  const label = { label: binding.name, idTail: binding.idTail }
  const sent =
    binding.connector === 'lark'
      ? await deps.postLark({
          botId: bot.id,
          appId: binding.targetId,
          text,
          ...(input.uuid ? { uuid: larkOwnerPostUuid(input.uuid) } : {})
        })
      : await deps.postTelegram({
          botId: bot.id,
          botName: bot.name,
          telegramBotId: binding.targetId,
          text
        })
  if (sent.ok) {
    return {
      ok: true,
      connector: binding.connector,
      ...(binding.connector === 'lark'
        ? { appId: binding.targetId }
        : { telegramBotId: binding.targetId }),
      label: binding.name
    }
  }
  // The sender re-checked the target; its refusal is the reason, and its words are more exact.
  const refusal = botNotifyRefusalFromSend(sent)
  return refuse(refusal, {
    connector: binding.connector,
    connectorName: binding.connectorName,
    ...label,
    ...(sent.error ? { error: sent.error } : {}),
    ...(sent.detail ? { detail: sent.detail } : {})
  })
}

/** A connector sender's refusal, as the shared vocabulary names it. */
function botNotifyRefusalFromSend(
  sent: Extract<BotNotifySendResult, { ok: false }>
): Extract<BotNotifyResult, { ok: false }>['refusal'] {
  // The sender may name no refusal at all: a send that threw, which surfaces as send_failed.
  const refusal = sent.refusal ?? 'send_failed'
  switch (refusal) {
    case 'connector_off':
    case 'not_paired':
    case 'empty_text':
    case 'send_failed':
      return refusal
    case 'app_not_found':
    case 'preferred_app_unavailable':
    case 'no_feishu_app':
    case 'target_gone':
    case 'not_owner':
    case 'not_owner_dm':
      return 'target_gone'
    case 'app_ambiguous':
      return 'ambiguous'
    default:
      return 'send_failed'
  }
}

/** Whether a bots.update may save this target: it must be one of the bot's own connectors, switched
 *  on, holding a paired owner. Returns the reason when it may not, else null. */
export async function preferredNotifySaveRefusal(
  deps: BotNotifyDelivery,
  bot: Pick<Bot, 'name' | 'larkApps' | 'telegramBots'>,
  target: BotPreferredNotify
): Promise<string | null> {
  if (!isBotNotifyConnector(target.connector)) {
    const name = botNotifyConnectorName(target.connector)
    return `${name} can’t send a proactive message from this version of Orca. Choose Feishu / Lark or Telegram.`
  }
  const support = botNotifySupport(target.connector)
  if (!support.proactive) {
    return `${botNotifyConnectorName(target.connector)} can’t message the owner on its own.${support.why ? ` ${support.why}` : ''}`
  }
  if (botNotifyBindingsOf(bot, target).length !== 1) {
    return `${botNotifyConnectorName(target.connector)} isn’t connected to this bot, so it can’t be its notification target. Connect it first.`
  }
  if (!(await deps.connectorOn(target.connector).catch(() => false))) {
    return `${botNotifyConnectorName(target.connector)} is off on this computer, so it can’t be the notification target yet.`
  }
  if (!(await deps.paired(target).catch(() => false))) {
    return `${botNotifyConnectorName(target.connector)} has no paired owner yet. Message it from the owner’s account, send the pairing code it gives, then choose it.`
  }
  // A target its service has just rejected refuses every send: the setting, the save and the sender
  // judge the same facts, so an older client or a direct call cannot save one that can never post.
  if (deps.usable && !(await deps.usable(target).catch(() => true))) {
    return `${botNotifyConnectorName(target.connector)} isn’t accepting its saved credentials right now, so it can’t be the notification target. Reconnect it, then choose it.`
  }
  return null
}

/** The real delivery, from the host's live connectors: nothing on this computer, nothing leaves. */
export function runtimeBotNotify(runtime: OrcaRuntimeService): BotNotifyDelivery {
  const larkHost = async () =>
    runtime.larkHost ?? (await runtime.larkHostLifecycle?.startIfConfigured()) ?? null
  const telegramHost = async () =>
    runtime.telegramHost ?? (await runtime.telegramHostLifecycle?.startIfConfigured()) ?? null
  return {
    connectorOn: async (connector) => {
      if (connector === 'lark') {
        const host = await larkHost()
        return Boolean(host?.isEnabled())
      }
      if (connector === 'telegram') {
        return Boolean(await telegramHost())
      }
      return false
    },
    paired: async (target) => {
      if (target.connector === 'lark') {
        const appId = target.appId
        if (!appId) {
          return false
        }
        const credential = await (await larkHost())?.credentialStore.getApp(appId)
        return Boolean(credential?.ownerOpenId)
      }
      if (target.connector === 'telegram') {
        const telegramBotId = target.telegramBotId
        if (!telegramBotId) {
          return false
        }
        const credential = await (await telegramHost())?.credentialStore.getBot(telegramBotId)
        return Boolean(credential?.ownerUserId)
      }
      return false
    },
    usable: async (target) => {
      if (target.connector === 'lark') {
        const appId = target.appId
        const host = await larkHost()
        // A rejected App Secret fails every post; a reconnect or a stale socket does not.
        return (
          !appId ||
          !host ||
          host.wsManager.getConnectionState(appId) !== 'failed' ||
          host.wsManager.getFailureReason(appId) !== 'auth_error'
        )
      }
      if (target.connector === 'telegram') {
        const telegramBotId = target.telegramBotId
        const host = await telegramHost()
        const pollState = telegramBotId
          ? host?.getPollerDiagnostics(telegramBotId)?.pollState
          : undefined
        return pollState !== 'auth_error' && pollState !== 'failed'
      }
      return true
    },
    postLark: async ({ botId, appId, text, uuid }) => {
      const host = await larkHost()
      if (!host) {
        return { ok: false, refusal: 'connector_off' }
      }
      const posted = await host.postToBotOwner({
        botId,
        appId,
        text,
        ...(uuid ? { uuid } : {})
      })
      return posted.ok
        ? { ok: true }
        : {
            ok: false,
            refusal: posted.refusal,
            detail: larkOwnerDmRefusalLine(posted, "this bot's owner")
          }
    },
    postTelegram: async ({ botId, botName, telegramBotId, text }) => {
      const host = await telegramHost()
      if (!host) {
        return { ok: false, refusal: 'connector_off' }
      }
      // The host's own reads: its credential, its live client, and the bot's name for a file footer.
      const posted = await postTelegramOwnerDm(
        {
          credential: await host.credentialStore.getBot(telegramBotId),
          client: host.getClient(telegramBotId),
          stateStore: host.stateStore,
          botName
        },
        { botId, text }
      )
      return posted.ok
        ? { ok: true }
        : {
            ok: false,
            ...(posted.refusal ? { refusal: posted.refusal } : {}),
            ...(posted.error ? { error: posted.error } : {})
          }
    }
  }
}
