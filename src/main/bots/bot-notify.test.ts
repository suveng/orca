// A proactive notification leaves once, through the one target the bot saved: no broadcast, no
// fallback to another app when that target is gone, unpaired or switched off, no send at all when
// nothing is chosen — and the same call is what `orca bot notify` and an automation's result use.
import { describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { BotPreferredNotify } from '../../shared/bots/bot-preferred-notify'
import {
  postToPreferredNotify,
  preferredNotifySaveRefusal,
  type BotNotifyDelivery,
  type BotNotifySendResult
} from './bot-notify'

const APP_A = 'cli_a1b2c3d4e5f60001'
const APP_B = 'cli_b1b2c3d4e5f60002'
const TG = '7000000001'

type Sent =
  | { connector: 'lark'; botId: string; appId: string; text: string; uuid?: string }
  | { connector: 'telegram'; botId: string; telegramBotId: string; text: string }

function harness(options: {
  preferredNotify?: BotPreferredNotify
  larkApps?: string[]
  telegram?: boolean
  paired?: boolean
  usable?: boolean
  on?: boolean
  answer?: BotNotifySendResult
}) {
  const sent: Sent[] = []
  const delivery: BotNotifyDelivery = {
    connectorOn: async () => options.on ?? true,
    paired: async () => options.paired ?? true,
    usable: async () => options.usable ?? true,
    postLark: async ({ botId, appId, text, uuid }) => {
      sent.push({ connector: 'lark', botId, appId, text, ...(uuid ? { uuid } : {}) })
      return options.answer ?? { ok: true }
    },
    postTelegram: async ({ botId, telegramBotId, text }) => {
      sent.push({ connector: 'telegram', botId, telegramBotId, text })
      return options.answer ?? { ok: true }
    }
  }
  const bot = {
    id: 'bot-scout',
    name: 'Scout',
    larkApps: (options.larkApps ?? [APP_A, APP_B]).map((appId) => ({ appId, region: 'lark' })),
    telegramBots: options.telegram ? [{ telegramBotId: TG, botUsername: 'scout_bot' }] : [],
    ...(options.preferredNotify ? { preferredNotify: options.preferredNotify } : {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this path reads only the target fields.
  const bots = (): readonly Bot[] => [bot as unknown as Bot]
  return { sent, delivery, bots }
}

describe('sending a bot’s proactive notification', () => {
  it('posts once through the chosen Feishu app, never the other one', async () => {
    const { sent, delivery, bots } = harness({
      preferredNotify: { connector: 'lark', appId: APP_B }
    })
    const result = await postToPreferredNotify(
      delivery,
      { botId: 'bot-scout', text: 'Build is green.' },
      bots
    )
    expect(sent).toEqual([
      { connector: 'lark', botId: 'bot-scout', appId: APP_B, text: 'Build is green.' }
    ])
    expect(result).toEqual({ ok: true, connector: 'lark', appId: APP_B, label: 'Scout' })
  })

  it('posts through the chosen Telegram bot, and nowhere else', async () => {
    const { sent, delivery, bots } = harness({
      telegram: true,
      preferredNotify: { connector: 'telegram', telegramBotId: TG }
    })
    const result = await postToPreferredNotify(
      delivery,
      { botId: 'bot-scout', text: 'Done.' },
      bots
    )
    expect(sent).toEqual([
      { connector: 'telegram', botId: 'bot-scout', telegramBotId: TG, text: 'Done.' }
    ])
    expect(result.ok && result.connector).toBe('telegram')
  })

  it('sends nothing when no target is chosen', async () => {
    const { sent, delivery, bots } = harness({})
    const result = await postToPreferredNotify(delivery, { botId: 'bot-scout', text: 'Hi' }, bots)
    expect(sent).toEqual([])
    expect(result).toMatchObject({ ok: false, refusal: 'none' })
  })

  it('sends nothing to another app when the chosen app is gone', async () => {
    const { sent, delivery, bots } = harness({
      larkApps: [APP_A],
      preferredNotify: { connector: 'lark', appId: APP_B }
    })
    const result = await postToPreferredNotify(delivery, { botId: 'bot-scout', text: 'Hi' }, bots)
    expect(sent).toEqual([])
    expect(result).toMatchObject({ ok: false, refusal: 'target_gone' })
  })

  it('sends nothing when the target lost its paired owner, or its connector is off', async () => {
    const unpaired = harness({
      preferredNotify: { connector: 'lark', appId: APP_A },
      paired: false
    })
    expect(
      await postToPreferredNotify(
        unpaired.delivery,
        { botId: 'bot-scout', text: 'Hi' },
        unpaired.bots
      )
    ).toMatchObject({ ok: false, refusal: 'not_paired' })
    expect(unpaired.sent).toEqual([])

    const off = harness({ preferredNotify: { connector: 'lark', appId: APP_A }, on: false })
    expect(
      await postToPreferredNotify(off.delivery, { botId: 'bot-scout', text: 'Hi' }, off.bots)
    ).toMatchObject({ ok: false, refusal: 'connector_off' })
    expect(off.sent).toEqual([])
  })

  it('sends nothing through a target the service rejected', async () => {
    const { sent, delivery, bots } = harness({
      preferredNotify: { connector: 'lark', appId: APP_A },
      usable: false
    })
    expect(
      await postToPreferredNotify(delivery, { botId: 'bot-scout', text: 'Hi' }, bots)
    ).toMatchObject({ ok: false, refusal: 'target_disconnected' })
    expect(sent).toEqual([])
  })

  it('carries a run’s uuid as the Feishu delivery id, so a retry does not post twice', async () => {
    const { sent, delivery, bots } = harness({
      preferredNotify: { connector: 'lark', appId: APP_A }
    })
    await postToPreferredNotify(
      delivery,
      { botId: 'bot-scout', text: 'Hi', uuid: 'run-result:run-1' },
      bots
    )
    expect(sent[0]).toMatchObject({ connector: 'lark' })
    expect(sent[0]?.connector === 'lark' ? sent[0].uuid : undefined).toMatch(
      /^lark-post-[0-9a-f]{32}$/
    )
  })

  it('keeps the connector’s own refusal when the send is refused at the last moment', async () => {
    const { sent, delivery, bots } = harness({
      preferredNotify: { connector: 'lark', appId: APP_A },
      answer: {
        ok: false,
        refusal: 'not_owner_dm',
        detail: "That DM is no longer proven to be the paired owner's, so nothing was posted."
      }
    })
    const result = await postToPreferredNotify(delivery, { botId: 'bot-scout', text: 'Hi' }, bots)
    expect(sent).toHaveLength(1)
    expect(result).toMatchObject({
      ok: false,
      refusal: 'target_gone',
      detail: "That DM is no longer proven to be the paired owner's, so nothing was posted."
    })
  })

  it('sends nothing for empty text, or when the bot is gone', async () => {
    const { sent, delivery, bots } = harness({
      preferredNotify: { connector: 'lark', appId: APP_A }
    })
    expect(
      await postToPreferredNotify(delivery, { botId: 'bot-scout', text: '   ' }, bots)
    ).toMatchObject({ ok: false, refusal: 'empty_text' })
    expect(
      await postToPreferredNotify(delivery, { botId: 'bot-other', text: 'Hi' }, bots)
    ).toMatchObject({ ok: false, refusal: 'bot_not_found' })
    expect(sent).toEqual([])
  })
})

describe('what bots.update may save as the target', () => {
  const bindable = {
    name: 'Scout',
    larkApps: [{ appId: APP_A, region: 'lark' as const }],
    telegramBots: [{ telegramBotId: TG, botUsername: 'scout_bot' }]
  }

  it('accepts a connected, switched-on, paired target', async () => {
    const { delivery } = harness({})
    await expect(
      preferredNotifySaveRefusal(delivery, bindable, { connector: 'lark', appId: APP_A })
    ).resolves.toBeNull()
    await expect(
      preferredNotifySaveRefusal(delivery, bindable, { connector: 'telegram', telegramBotId: TG })
    ).resolves.toBeNull()
  })

  it('refuses an app this bot is not connected to, an unpaired one, and one switched off', async () => {
    const { delivery } = harness({})
    await expect(
      preferredNotifySaveRefusal(delivery, bindable, { connector: 'lark', appId: APP_B })
    ).resolves.toContain('isn’t connected to this bot')
    const unpaired = harness({ paired: false })
    await expect(
      preferredNotifySaveRefusal(unpaired.delivery, bindable, { connector: 'lark', appId: APP_A })
    ).resolves.toContain('has no paired owner yet')
    const off = harness({ on: false })
    await expect(
      preferredNotifySaveRefusal(off.delivery, bindable, { connector: 'lark', appId: APP_A })
    ).resolves.toContain('is off on this computer')
  })

  it('refuses a connector it cannot send through, naming it', async () => {
    const { delivery } = harness({})
    await expect(
      preferredNotifySaveRefusal(delivery, bindable, { connector: 'wechat' })
    ).resolves.toContain('wechat can’t send a proactive message')
  })
})
