// The automation editor's part of the preferred notification connector: which target a result would
// use, and the live facts that say whether it can send at all — the same ones the sender reads.
import type {
  BotNotifyRefusal,
  BotNotifyResolution
} from '../../../../../shared/bots/bot-preferred-notify'
import { resolveBotNotifyTarget } from '../../../../../shared/bots/bot-preferred-notify'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotLarkView } from '@/lib/bot-lark-state'
import type { BotTelegramView } from '@/lib/bot-telegram-state'
import { useTranslate } from '@/i18n/use-translate'

/** Whether the host says this app still accepts posts: a rejected App Secret fails every send. */
function larkAppAcceptsPosts(view: BotLarkView, appId: string): boolean {
  if (view.status !== 'ready') {
    return true
  }
  const app = view.lark.apps.find((entry) => entry.appId === appId)
  return !(app?.wsState === 'failed' && app.wsFailureReason === 'auth_error')
}

/** Whether Telegram still accepts this bot's token: a refused token sends nothing. */
function telegramBotAcceptsPosts(view: BotTelegramView, telegramBotId: string): boolean {
  if (view.status !== 'ready') {
    return true
  }
  const pollState = view.telegram.bots.find(
    (entry) => entry.telegramBotId === telegramBotId
  )?.pollState
  return pollState !== 'auth_error' && pollState !== 'failed'
}

/** What the editor shows about the bot's one target, resolved the way the sender resolves it. */
export type PreferredNotifyFacts = {
  ok: boolean
  refusal: BotNotifyRefusal | null
  /** Blocked for a reason a person can fix: a task not already on it cannot pick it. */
  blocked: boolean
  targetName: string | null
  platform: string | null
}

export function preferredNotifyFacts(
  bot: Pick<
    Bot,
    'name' | 'larkApps' | 'preferredLarkAppId' | 'preferredNotify' | 'telegramBots' | 'hostId'
  > | null,
  liveLark: BotLarkView,
  liveTelegram: BotTelegramView
): PreferredNotifyFacts {
  const choice: BotNotifyResolution | null = bot
    ? resolveBotNotifyTarget(bot, {
        connectorOn: (connector) =>
          connector === 'lark'
            ? liveLark.status !== 'off'
            : connector === 'telegram'
              ? liveTelegram.status !== 'off'
              : false,
        paired: (chosen) =>
          chosen.connector === 'lark'
            ? liveLark.status === 'ready' &&
              Boolean(liveLark.lark.apps.find((app) => app.appId === chosen.appId)?.ownerOpenId)
            : liveTelegram.status === 'ready' &&
              Boolean(
                liveTelegram.telegram.bots.find(
                  (entry) => entry.telegramBotId === chosen.telegramBotId
                )?.ownerTelegramUserId
              ),
        usable: (chosen) =>
          chosen.connector === 'lark'
            ? liveLark.status !== 'ready' || larkAppAcceptsPosts(liveLark, chosen.appId ?? '')
            : liveTelegram.status !== 'ready' ||
              telegramBotAcceptsPosts(liveTelegram, chosen.telegramBotId ?? '')
      })
    : null
  const refusal = choice?.ok === false ? choice.refusal : null
  return {
    ok: choice?.ok === true,
    refusal,
    blocked: refusal !== null && refusal !== 'none',
    targetName: choice?.ok === true ? choice.binding.name : null,
    platform: choice?.ok === true ? choice.binding.connectorName : null
  }
}

/** The option in Send results to: the target it would use, or which fix it needs. */
export function PreferredNotifyOptionLabel({ facts }: { facts: PreferredNotifyFacts }): string {
  const t = useTranslate()
  if (facts.refusal === 'none') {
    return t(
      'automations.botTarget.resultsToPreferredNeedsTarget',
      'Preferred notification connector (none chosen)'
    )
  }
  if (facts.refusal === 'not_paired') {
    return t(
      'automations.botTarget.resultsToPreferredNeedsPairing',
      'Preferred notification connector (owner not paired)'
    )
  }
  if (facts.refusal === 'target_disconnected') {
    return t(
      'automations.botTarget.resultsToPreferredDisconnected',
      'Preferred notification connector (credentials rejected)'
    )
  }
  if (facts.blocked) {
    return t(
      'automations.botTarget.resultsToPreferredUnusable',
      'Preferred notification connector (target disconnected)'
    )
  }
  return t(
    'automations.botTarget.resultsToPreferred',
    'Preferred notification connector · {{target}}',
    { target: facts.targetName ?? '' }
  )
}

/** The line under it: where the result would go, or why it would not. */
export function PreferredNotifyHint({
  facts,
  botName
}: {
  facts: PreferredNotifyFacts
  botName: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <p className="text-xs leading-5 text-muted-foreground" data-testid="preferred-notify-hint">
      {facts.ok
        ? t(
            'automations.botTarget.resultsToPreferredSends',
            'Sends to {{target}} on {{platform}}. Change it for {{bot}} in Settings, Bots, Connectors.',
            { target: facts.targetName ?? '', platform: facts.platform ?? '', bot: botName }
          )
        : facts.refusal === 'none'
          ? t(
              'automations.botTarget.resultsToPreferredChoose',
              '{{bot}} has no preferred notification connector yet, so this would send nothing. Choose one in Settings, Bots, Connectors.',
              { bot: botName }
            )
          : facts.refusal === 'not_paired'
            ? t(
                'automations.botTarget.resultsToPreferredUnpaired',
                'That target has no paired owner yet, so this would send nothing. Pair it from the owner’s account first.',
                {}
              )
            : facts.refusal === 'target_disconnected'
              ? t(
                  'automations.botTarget.resultsToPreferredRejected',
                  'That target is disconnected: its service rejected the saved credentials, so this would send nothing. Reconnect it, then try again.',
                  {}
                )
              : t(
                  'automations.botTarget.resultsToPreferredGone',
                  'The preferred notification target is no longer connected, so this would send nothing. Choose another one for {{bot}} in Settings, Bots, Connectors.',
                  { bot: botName }
                )}
    </p>
  )
}
