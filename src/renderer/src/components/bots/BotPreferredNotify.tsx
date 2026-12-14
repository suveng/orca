// The bot's one preferred notification target: which connector, and which of its apps or accounts,
// takes a proactive message nobody addressed ("send me the results"). Only a target that is connected,
// switched on and paired with the owner can be chosen; the rest say why, and reply-only connectors
// are listed so the page never implies a DM they can't start.
import React, { useState } from 'react'
import { toast } from 'sonner'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { useTranslate } from '@/i18n/use-translate'
import { updateBot } from '@/lib/bot-catalog'
import { useBotLark } from '@/lib/bot-lark-state'
import { useBotTelegram } from '@/lib/bot-telegram-state'
import {
  botNotifyBindings,
  botNotifyConnectorName,
  botNotifyIdTail,
  botNotifySupport,
  botNotifyTargetId,
  botNotifyTargetKey,
  isBotNotifyConnector,
  type BotNotifyBinding,
  type BotPreferredNotify
} from '../../../../shared/bots/bot-preferred-notify'
import { botDiscordServers, botSlackApps, type Bot } from '../../../../shared/bot-types'
import { BotConnectorCaption } from './bot-connector-people'
import { botErrorMessage } from './bot-presentation'

/** Saves the choice; returns the failure instead of throwing, so the component stays bailout-free. */
async function savePreferredTarget(
  bot: Bot,
  target: BotPreferredNotify | null
): Promise<Error | null> {
  try {
    await updateBot(bot, { preferredNotify: target })
    return null
  } catch (error: unknown) {
    return error instanceof Error ? error : new Error(String(error))
  }
}

/** What a person sees for one candidate: whether it can send now, and if not, why. */
type CandidateState =
  | 'effective'
  | 'chosen'
  | 'not_paired'
  | 'disconnected'
  | 'connector_off'
  | 'gone'
  | 'reply_only'

type Candidate = {
  key: string
  /** Nothing for a reply-only connector: it can never be chosen. */
  target?: BotPreferredNotify
  name: string
  detail: string
  state: CandidateState
}

const NONE = 'none'

/** Whether the host's live catalog lists this app with the owner it was paired with. */
function larkPairState(
  view: ReturnType<typeof useBotLark>,
  appId: string
): 'paired' | 'not_paired' | 'disconnected' | 'off' | 'unknown' {
  if (view.status === 'off') {
    return 'off'
  }
  if (view.status !== 'ready') {
    return 'unknown'
  }
  const app = view.lark.apps.find((entry) => entry.appId === appId)
  if (!app) {
    return 'unknown'
  }
  // The service rejected the saved credentials: nothing can be posted until it is reconnected.
  if (app.wsState === 'failed' && app.wsFailureReason === 'auth_error') {
    return 'disconnected'
  }
  return app.ownerOpenId ? 'paired' : 'not_paired'
}

function telegramPairState(
  view: ReturnType<typeof useBotTelegram>,
  telegramBotId: string
): 'paired' | 'not_paired' | 'disconnected' | 'off' | 'unknown' {
  if (view.status === 'off') {
    return 'off'
  }
  if (view.status !== 'ready') {
    return 'unknown'
  }
  const bot = view.telegram.bots.find((entry) => entry.telegramBotId === telegramBotId)
  if (!bot) {
    return 'unknown'
  }
  // Telegram refused the bot's token: nothing can be posted until it is reconnected.
  if (bot.pollState === 'auth_error' || bot.pollState === 'failed') {
    return 'disconnected'
  }
  return bot.ownerTelegramUserId ? 'paired' : 'not_paired'
}

/** A saved target that no longer names a connected app, app or account: still shown, so it can be
 *  fixed rather than silently followed by another one. */
function goneCandidate(target: BotPreferredNotify): Candidate {
  const id = botNotifyTargetId(target)
  return {
    // Its own key, so the radio shows the saved target as the current value even while it is broken.
    key: botNotifyTargetKey(target),
    target,
    name: botNotifyConnectorName(target.connector),
    detail: botNotifyIdTail(id),
    state: 'gone'
  }
}

/** The bot's notification target setting: one radio choice per connected app or account. */
export function BotPreferredNotify({
  bot,
  readOnly = false
}: {
  bot: Bot
  readOnly?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const bindings = botNotifyBindings(bot)
  const hasLark = bindings.some((binding) => binding.connector === 'lark')
  const hasTelegram = bindings.some((binding) => binding.connector === 'telegram')
  const liveLark = useBotLark(bot.hostId, hasLark)
  const liveTelegram = useBotTelegram(bot.hostId, hasTelegram)
  const saved = bot.preferredNotify
  const savedKey = saved
    ? `${saved.connector}:${saved.connector === 'lark' ? (saved.appId ?? '') : (saved.telegramBotId ?? '')}`
    : null
  const savedIsBound = bindings.some(
    (binding) =>
      binding.target.connector === saved?.connector &&
      (binding.target.appId ?? binding.target.telegramBotId) ===
        (saved?.connector === 'lark' ? saved?.appId : saved?.telegramBotId)
  )

  const pairStateOf = (binding: BotNotifyBinding) =>
    binding.connector === 'lark'
      ? larkPairState(liveLark, binding.targetId)
      : telegramPairState(liveTelegram, binding.targetId)

  const candidates: Candidate[] = bindings.map((binding) => {
    const pairState = pairStateOf(binding)
    const state: CandidateState =
      pairState === 'off'
        ? 'connector_off'
        : pairState === 'disconnected'
          ? 'disconnected'
          : pairState === 'not_paired'
            ? 'not_paired'
            : savedKey === `${binding.connector}:${binding.targetId}`
              ? 'effective'
              : 'chosen'
    return {
      key: `${binding.connector}:${binding.targetId}`,
      target: binding.target,
      name: binding.name,
      detail: `${binding.connectorName} · ${binding.idTail}`,
      state
    }
  })
  // A saved target whose app or bot is no longer connected: named, never quietly replaced.
  const gone = saved && !savedIsBound ? goneCandidate(saved) : null
  // Connectors this bot has that can only reply: shown disabled, with the reason.
  const replyOnly: Candidate[] = [
    ...(botSlackApps(bot).length > 0 ? [{ connector: 'slack', name: 'Slack' }] : []),
    ...(botDiscordServers(bot).length > 0 ? [{ connector: 'discord', name: 'Discord' }] : [])
  ].map(({ connector, name }) => ({
    key: `reply:${connector}`,
    name,
    detail: botNotifySupport(connector).why ?? '',
    state: 'reply_only' as const
  }))

  const choose = async (value: string): Promise<void> => {
    const target =
      value === NONE
        ? null
        : (candidates.find((candidate) => candidate.key === value)?.target ?? gone?.target ?? null)
    setSaving(true)
    const failure = await savePreferredTarget(bot, target)
    setSaving(false)
    if (failure) {
      toast.error(
        t('bots.preferredNotify.saveFailed', 'Could not save the notification target. Try again.')
      )
      console.warn('[bots] saving the preferred notification connector failed', failure)
      console.warn(botErrorMessage(failure))
    }
  }

  const stateLine = (candidate: Candidate): string | null => {
    switch (candidate.state) {
      case 'effective':
        return t(
          'bots.preferredNotify.effective',
          'Preferred and sending now: proactive messages nobody addressed come here.'
        )
      case 'not_paired':
        return t(
          'bots.preferredNotify.notPaired',
          'No paired owner yet, so nothing can be sent here. Message it from the owner’s account and send the pairing code it gives.'
        )
      case 'disconnected':
        return t(
          'bots.preferredNotify.disconnected',
          'Disconnected: its service rejected the saved credentials, so nothing can be sent until it is reconnected.'
        )
      case 'connector_off':
        return t(
          'bots.preferredNotify.off',
          'Off on this computer right now, so nothing can be sent.'
        )
      case 'gone':
        return t(
          'bots.preferredNotify.gone',
          'This is no longer connected to the bot, so nothing can be sent. Choose another target.'
        )
      case 'reply_only':
        return t(
          'bots.preferredNotify.replyOnly',
          'Replies only: it can’t message the owner on its own.'
        )
      case 'chosen':
        return null
    }
  }

  const disabled = (candidate: Candidate): boolean =>
    readOnly ||
    saving ||
    candidate.state === 'not_paired' ||
    candidate.state === 'disconnected' ||
    candidate.state === 'connector_off' ||
    candidate.state === 'gone' ||
    candidate.state === 'reply_only'

  const rows = [...candidates, ...(gone ? [gone] : []), ...replyOnly]

  return (
    <section
      className="mb-2 rounded-[10px] border border-border bg-card p-3"
      data-testid="bot-preferred-notify"
    >
      <BotConnectorCaption
        title={t('bots.preferredNotify.title', 'Preferred notification connector')}
      />
      <p className="mb-2 text-xs leading-5 text-muted-foreground">
        {t(
          'bots.preferredNotify.help',
          'Where {{name}} sends a proactive message when you didn’t name a connector, such as “send me the results”. A direct question is always answered where it was asked; turning this off leaves a Feishu / Lark app choice working for scheduled results.',
          { name: bot.name }
        )}
      </p>
      <RadioGroup
        value={savedKey ?? NONE}
        onValueChange={(value) => void choose(value)}
        aria-label={t('bots.preferredNotify.title', 'Preferred notification connector')}
      >
        <div className="flex items-start gap-2 rounded-md px-1.5 py-1.5">
          <RadioGroupItem
            value={NONE}
            id="bot-preferred-notify-none"
            disabled={readOnly || saving}
            className="mt-0.5"
          />
          <label
            htmlFor="bot-preferred-notify-none"
            className="min-w-0 flex-1 cursor-pointer text-xs leading-5"
          >
            {t(
              'bots.preferredNotify.none',
              'None: proactive messages nobody addressed send nothing'
            )}
          </label>
        </div>
        {rows.map((candidate) => (
          <div
            key={candidate.key}
            className="flex items-start gap-2 rounded-md px-1.5 py-1.5"
            data-testid={`bot-preferred-notify-${candidate.state}`}
            data-candidate={candidate.key}
          >
            <RadioGroupItem
              value={candidate.key}
              id={`bot-preferred-notify-${candidate.key}`}
              disabled={candidate.target ? disabled(candidate) : true}
              className="mt-0.5"
            />
            <div className="min-w-0 flex-1">
              <label
                htmlFor={`bot-preferred-notify-${candidate.key}`}
                className={`block text-xs leading-5 ${
                  disabled(candidate) && candidate.state !== 'effective'
                    ? 'text-muted-foreground'
                    : 'text-foreground'
                }`}
              >
                {candidate.name}
                {candidate.target ? (
                  <span className="text-muted-foreground"> · {candidate.detail}</span>
                ) : null}
              </label>
              {stateLine(candidate) ? (
                <p className="text-2xs leading-4 text-muted-foreground">{stateLine(candidate)}</p>
              ) : null}
            </div>
          </div>
        ))}
      </RadioGroup>
      {rows.length === 0 ? (
        <p
          className="text-xs leading-5 text-muted-foreground"
          data-testid="bot-preferred-notify-empty"
        >
          {t(
            'bots.preferredNotify.noTargets',
            'Connect Feishu / Lark or Telegram first: only a connector paired with your owner can take these messages.'
          )}
        </p>
      ) : null}
    </section>
  )
}

/** Whether this bot has any connector that could ever be a notification target. */
export function hasNotifyTargets(bot: Bot): boolean {
  return botNotifyBindings(bot).some((binding) => isBotNotifyConnector(binding.connector))
}
