// Which of a bot's connectors takes a proactive notification nobody addressed, and whether it can:
// a named app or account inside one connector, proven paired, or nothing at all. Every path that
// sends on the bot's behalf resolves here, so no caller falls back to another connector or target.
import type { Bot } from '../bot-types'
import { botLarkApps, botTelegramBots } from '../bot-types'
import { larkAppName, larkAppShortId } from '../lark/lark-proactive-app'
import {
  botNotifyConnectorName,
  botNotifyIdTail,
  botNotifyTargetId,
  botNotifyTargetKey,
  isBotNotifyConnector,
  type BotNotifyConnector,
  type BotNotifyRefusal,
  type BotNotifyResult,
  type BotPreferredNotify
} from './bot-preferred-notify-schema'

export {
  BOT_NOTIFY_CONNECTORS,
  BOT_NOTIFY_CONNECTOR_NAMES,
  BOT_NOTIFY_REFUSALS,
  BOT_NOTIFY_SETTINGS_PATH,
  BotPreferredNotifySchema,
  botNotifyConnectorName,
  botNotifyIdTail,
  botNotifyRefusalLine,
  botNotifyRefusalWords,
  botNotifyResultLine,
  botNotifyTargetId,
  botNotifyTargetKey,
  isBotNotifyConnector,
  type BotNotifyConnector,
  type BotNotifyRefusal,
  type BotNotifyResult,
  type BotPreferredNotify
} from './bot-preferred-notify-schema'

/** One target a person can choose: a bound app or bot, as it shows in the settings list. */
export type BotNotifyBinding = {
  target: BotPreferredNotify
  /** The connector, as the settings say it. */
  connector: BotNotifyConnector
  connectorName: string
  /** The app's or bot's own name, so two of them stay distinguishable. */
  name: string
  /** The stable id inside the connector. */
  targetId: string
  /** Enough of that id to tell two same-named targets apart. */
  idTail: string
}

/** How a connector behaves for a proactive notification. Only `proactive` ones can be chosen; the
 *  rest are still listed as reply-only, so the page never offers a DM the connector can't start. */
export type BotNotifySupport = { proactive: boolean; why?: string }

const NOTIFY_SUPPORT: Record<string, BotNotifySupport> = {
  lark: { proactive: true },
  telegram: { proactive: true },
  slack: {
    proactive: false,
    why: 'Slack posts into a channel or thread, not a DM to its owner.'
  },
  discord: {
    proactive: false,
    why: 'Discord DMs to the owner aren’t wired up yet; it replies where it was asked.'
  },
  imessage: {
    proactive: false,
    why: 'iMessage answers the person who wrote; it never starts a message.'
  },
  webhooks: { proactive: false, why: 'Webhooks bring events in; they never send anything out.' }
}

export function botNotifySupport(connector: string): BotNotifySupport {
  return (
    NOTIFY_SUPPORT[connector] ?? {
      proactive: false,
      why: 'This version of Orca can’t send through it, so it only replies where it was asked.'
    }
  )
}

/** The Telegram bot's name for a person: its own name, or its @username when it has none. */
function telegramName(link: { botName?: string; botUsername: string }): string {
  return link.botName?.trim() || `@${link.botUsername}`
}

/** Every target this bot could notify through today, in the order its apps and bots are saved. */
export function botNotifyBindings(
  bot: Pick<Bot, 'name' | 'larkApps' | 'telegramBots'>
): BotNotifyBinding[] {
  const lark = botLarkApps(bot).map((app): BotNotifyBinding => ({
    target: { connector: 'lark', appId: app.appId },
    connector: 'lark',
    connectorName: botNotifyConnectorName('lark'),
    name: larkAppName(app, bot.name),
    targetId: app.appId,
    idTail: larkAppShortId(app.appId)
  }))
  const telegram = botTelegramBots(bot).map((link): BotNotifyBinding => ({
    target: { connector: 'telegram', telegramBotId: link.telegramBotId },
    connector: 'telegram',
    connectorName: botNotifyConnectorName('telegram'),
    name: telegramName(link),
    targetId: link.telegramBotId,
    idTail: botNotifyIdTail(link.telegramBotId)
  }))
  return [...lark, ...telegram]
}

/** The bindings a saved preference names; none when the app or bot is no longer connected. */
export function botNotifyBindingsOf(
  bot: Pick<Bot, 'name' | 'larkApps' | 'telegramBots'>,
  target: BotPreferredNotify
): BotNotifyBinding[] {
  const key = botNotifyTargetKey(target)
  return botNotifyBindings(bot).filter((binding) => botNotifyTargetKey(binding.target) === key)
}

/** What a host must say about its live connectors to resolve the bot's preference. Both answers are
 *  read at the moment of sending, so a target that was removed or unpaired meanwhile sends nothing. */
export type BotNotifyHostFacts = {
  /** Whether that connector is switched on and can send on this computer now. */
  connectorOn: (connector: string) => boolean
  /** Whether that exact target has a paired owner right now. */
  paired: (target: BotPreferredNotify) => boolean
  /** Whether its service still accepts it (a rejected credential is not deliverable); absent reads yes. */
  usable?: (target: BotPreferredNotify) => boolean
}

export type BotNotifyResolution =
  | { ok: true; binding: BotNotifyBinding }
  | {
      ok: false
      refusal: BotNotifyRefusal
      target?: BotPreferredNotify
      connector?: string
      connectorName?: string
      label?: string
      idTail?: string
    }

/** Which one target a proactive notification goes to: the bot's saved preference, proven bound,
 *  switched on and paired. No preference, a removed or replaced app, an unnamed target, a connector
 *  this version can't send through, or an unpaired one all resolve to nothing — never a guess. */
export function resolveBotNotifyTarget(
  bot: Pick<Bot, 'name' | 'larkApps' | 'telegramBots' | 'preferredNotify'>,
  facts: BotNotifyHostFacts
): BotNotifyResolution {
  const target = bot.preferredNotify
  if (!target) {
    return { ok: false, refusal: 'none' }
  }
  const connectorName = botNotifyConnectorName(target.connector)
  if (!isBotNotifyConnector(target.connector)) {
    return {
      ok: false,
      refusal: 'unsupported',
      target,
      connector: target.connector,
      connectorName
    }
  }
  // A supported connector whose record doesn't say which app or account: nothing may be picked for it.
  if (!botNotifyTargetId(target)) {
    return { ok: false, refusal: 'ambiguous', target, connector: target.connector, connectorName }
  }
  const matches = botNotifyBindingsOf(bot, target)
  if (matches.length === 0) {
    return {
      ok: false,
      refusal: 'target_gone',
      target,
      connector: target.connector,
      connectorName
    }
  }
  if (matches.length > 1) {
    return { ok: false, refusal: 'ambiguous', target, connector: target.connector, connectorName }
  }
  const binding = matches[0]!
  if (!facts.connectorOn(target.connector)) {
    return {
      ok: false,
      refusal: 'connector_off',
      target,
      connector: target.connector,
      connectorName,
      label: binding.name,
      idTail: binding.idTail
    }
  }
  if (facts.usable && !facts.usable(target)) {
    return {
      ok: false,
      refusal: 'target_disconnected',
      target,
      connector: target.connector,
      connectorName,
      label: binding.name,
      idTail: binding.idTail
    }
  }
  if (!facts.paired(target)) {
    return {
      ok: false,
      refusal: 'not_paired',
      target,
      connector: target.connector,
      connectorName,
      label: binding.name,
      idTail: binding.idTail
    }
  }
  return { ok: true, binding }
}

/** A resolution's words for a caller that cannot send, or the target it names. */
export function botNotifyFailure(
  resolution: Extract<BotNotifyResolution, { ok: false }>
): Extract<BotNotifyResult, { ok: false }> {
  return {
    ok: false,
    refusal: resolution.refusal,
    ...(resolution.connector ? { connector: resolution.connector } : {}),
    ...(resolution.connectorName ? { connectorName: resolution.connectorName } : {}),
    ...(resolution.label ? { label: resolution.label } : {}),
    ...(resolution.idTail ? { idTail: resolution.idTail } : {})
  }
}

/** The fields of a bots.update that can move a bot's notification target. */
export type BotNotifyEdit = {
  preferredNotify?: BotPreferredNotify | null
  preferredLarkAppId?: string | null
}

export type BotNotifyEditResult = {
  preferredNotify?: BotPreferredNotify | null
  preferredLarkAppId?: string | null
}

/** Keeps the Feishu / Lark choice one setting rather than two that can disagree: choosing a Feishu
 *  app as the notification target is the bot's preferred app (what scheduled results and
 *  `orca feishu post` already use), and changing or clearing that app moves the target with it. */
export function withPreferredNotifyEdit(
  current: Pick<Bot, 'preferredNotify' | 'preferredLarkAppId'>,
  edit: BotNotifyEdit
): BotNotifyEditResult {
  if (edit.preferredNotify !== undefined) {
    const notify = edit.preferredNotify
    if (notify?.connector === 'lark') {
      return {
        preferredNotify: notify,
        preferredLarkAppId: notify.appId ?? edit.preferredLarkAppId ?? null
      }
    }
    return {
      preferredNotify: notify,
      ...(edit.preferredLarkAppId !== undefined
        ? { preferredLarkAppId: edit.preferredLarkAppId }
        : {})
    }
  }
  if (edit.preferredLarkAppId !== undefined) {
    if (current.preferredNotify?.connector !== 'lark') {
      // Another connector's target is untouched: only the Feishu app setting moved.
      return { preferredLarkAppId: edit.preferredLarkAppId }
    }
    const appId = edit.preferredLarkAppId ?? undefined
    return {
      preferredLarkAppId: edit.preferredLarkAppId,
      preferredNotify: appId ? { connector: 'lark', appId } : null
    }
  }
  return {}
}
