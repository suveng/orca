// The bot's one notification target, resolved: a named app or account inside one connector, proven
// bound and paired, or nothing. No preference, a removed target, an unnamed one, a connector this
// version can't send through or an unpaired one must all send nothing rather than pick another.
import { describe, expect, it } from 'vitest'
import type { Bot } from '../bot-types'
import {
  botNotifyBindings,
  botNotifySupport,
  botNotifyTargetKey,
  resolveBotNotifyTarget,
  withPreferredNotifyEdit
} from './bot-preferred-notify'
import { botNotifyRefusalLine, type BotNotifyResult } from './bot-preferred-notify-schema'

const APP_A = 'cli_a1b2c3d4e5f60001'
const APP_B = 'cli_b1b2c3d4e5f60002'
const TG_ONE = '7000000001'
const TG_TWO = '7000000002'

type BotFields = Pick<Bot, 'name' | 'larkApps' | 'telegramBots' | 'preferredNotify'>

const bot = (overrides: Partial<BotFields> = {}): BotFields => ({
  name: 'Scout',
  larkApps: [
    { appId: APP_A, region: 'lark' as const, botName: 'Scout Feishu' },
    { appId: APP_B, region: 'lark' as const, tenantName: 'Acme' }
  ],
  telegramBots: [
    { telegramBotId: TG_ONE, botUsername: 'scout_one_bot', botName: 'Scout One' },
    { telegramBotId: TG_TWO, botUsername: 'scout_two_bot' }
  ],
  ...overrides
})

const paired = () => true
const on = () => true
const nothing = () => false

describe('a bot’s notification targets', () => {
  it('lists every bound app and bot with a name and an id tail that tells same-named ones apart', () => {
    const bindings = botNotifyBindings(bot())
    expect(bindings.map((binding) => botNotifyTargetKey(binding.target))).toEqual([
      `lark:${APP_A}`,
      `lark:${APP_B}`,
      `telegram:${TG_ONE}`,
      `telegram:${TG_TWO}`
    ])
    expect(bindings[0]).toMatchObject({
      name: 'Scout Feishu',
      connectorName: 'Feishu / Lark',
      idTail: '5f60001'.slice(-6)
    })
    // No bot name: the @username stands in, so two bots with the same display name stay readable.
    expect(bindings[3]!.name).toBe('@scout_two_bot')
    expect(bindings[3]!.idTail).toBe('000002')
  })

  it('only offers connectors that can message the owner on their own', () => {
    expect(botNotifySupport('lark').proactive).toBe(true)
    expect(botNotifySupport('telegram').proactive).toBe(true)
    for (const connector of ['slack', 'discord', 'imessage', 'webhooks', 'wechat']) {
      expect(botNotifySupport(connector).proactive).toBe(false)
      expect(botNotifySupport(connector).why).toBeTruthy()
    }
  })
})

describe('resolving which target a proactive notification goes to', () => {
  it('sends nothing when the bot never chose one', () => {
    expect(resolveBotNotifyTarget(bot(), { connectorOn: on, paired })).toEqual({
      ok: false,
      refusal: 'none'
    })
  })

  it('resolves the named Feishu app, not the first one bound', () => {
    const resolution = resolveBotNotifyTarget(
      bot({ preferredNotify: { connector: 'lark', appId: APP_B } }),
      { connectorOn: on, paired }
    )
    expect(resolution.ok).toBe(true)
    expect(resolution.ok && resolution.binding.targetId).toBe(APP_B)
    expect(resolution.ok && resolution.binding.name).toBe('Acme')
  })

  it('resolves the exact Telegram bot when two are connected', () => {
    const resolution = resolveBotNotifyTarget(
      bot({ preferredNotify: { connector: 'telegram', telegramBotId: TG_TWO } }),
      { connectorOn: on, paired }
    )
    expect(resolution.ok && resolution.binding.targetId).toBe(TG_TWO)
  })

  it('sends nothing to a removed app instead of falling back to the one that is left', () => {
    const resolution = resolveBotNotifyTarget(
      bot({
        larkApps: [{ appId: APP_A, region: 'lark' }],
        preferredNotify: { connector: 'lark', appId: APP_B }
      }),
      { connectorOn: on, paired }
    )
    expect(resolution).toMatchObject({ ok: false, refusal: 'target_gone' })
  })

  it('sends nothing when the target has no paired owner, or its connector is off', () => {
    const target = { connector: 'lark', appId: APP_A }
    expect(
      resolveBotNotifyTarget(bot({ preferredNotify: target }), {
        connectorOn: on,
        paired: nothing
      })
    ).toMatchObject({ ok: false, refusal: 'not_paired', label: 'Scout Feishu' })
    expect(
      resolveBotNotifyTarget(bot({ preferredNotify: target }), {
        connectorOn: nothing,
        paired
      })
    ).toMatchObject({ ok: false, refusal: 'connector_off' })
  })

  it('sends nothing to a target its service no longer accepts', () => {
    const target = { connector: 'lark', appId: APP_A }
    expect(
      resolveBotNotifyTarget(bot({ preferredNotify: target }), {
        connectorOn: on,
        paired,
        usable: nothing
      })
    ).toMatchObject({ ok: false, refusal: 'target_disconnected', label: 'Scout Feishu' })
  })

  it('refuses a connector-only record rather than picking one of its apps', () => {
    expect(
      resolveBotNotifyTarget(bot({ preferredNotify: { connector: 'lark' } }), {
        connectorOn: on,
        paired
      })
    ).toMatchObject({ ok: false, refusal: 'ambiguous' })
  })

  it('refuses a connector this version has no send path for, naming it', () => {
    const resolution = resolveBotNotifyTarget(bot({ preferredNotify: { connector: 'wechat' } }), {
      connectorOn: on,
      paired
    })
    expect(resolution).toMatchObject({ ok: false, refusal: 'unsupported', connectorName: 'wechat' })
  })
})

describe('one Feishu / Lark choice, not two that can disagree', () => {
  it('choosing a Feishu app as the notification target makes it the preferred app too', () => {
    expect(
      withPreferredNotifyEdit(
        { preferredNotify: undefined, preferredLarkAppId: undefined },
        { preferredNotify: { connector: 'lark', appId: APP_A } }
      )
    ).toEqual({
      preferredNotify: { connector: 'lark', appId: APP_A },
      preferredLarkAppId: APP_A
    })
  })

  it('changing the preferred app moves a Feishu notification target with it', () => {
    expect(
      withPreferredNotifyEdit(
        { preferredNotify: { connector: 'lark', appId: APP_A }, preferredLarkAppId: APP_A },
        { preferredLarkAppId: APP_B }
      )
    ).toEqual({
      preferredNotify: { connector: 'lark', appId: APP_B },
      preferredLarkAppId: APP_B
    })
  })

  it('clearing the preferred app clears a Feishu notification target', () => {
    expect(
      withPreferredNotifyEdit(
        { preferredNotify: { connector: 'lark', appId: APP_A }, preferredLarkAppId: APP_A },
        { preferredLarkAppId: null }
      )
    ).toEqual({ preferredNotify: null, preferredLarkAppId: null })
  })

  it('leaves a Telegram target alone when only the Feishu app changes', () => {
    expect(
      withPreferredNotifyEdit(
        {
          preferredNotify: { connector: 'telegram', telegramBotId: TG_ONE },
          preferredLarkAppId: APP_A
        },
        { preferredLarkAppId: APP_B }
      )
    ).toEqual({ preferredLarkAppId: APP_B })
  })

  it('leaves older records alone: a preferred app alone is not a cross-connector choice', () => {
    expect(
      withPreferredNotifyEdit({ preferredNotify: undefined, preferredLarkAppId: APP_A }, {})
    ).toEqual({})
  })
})

describe('what a refusal says', () => {
  const refusalLine = (result: Extract<BotNotifyResult, { ok: false }>) =>
    botNotifyRefusalLine(result)

  it('points at the setting when the bot has none', () => {
    expect(refusalLine({ ok: false, refusal: 'none' })).toContain(
      'Settings, Bots, Connectors, in “Preferred notification connector”'
    )
  })

  it('names the removed target and id tail, and never offers another app', () => {
    const line = refusalLine({
      ok: false,
      refusal: 'target_gone',
      label: 'Acme',
      idTail: 'f60002',
      connectorName: 'Feishu / Lark'
    })
    expect(line).toContain('Acme (f60002)')
    expect(line).toContain('Choose another target')
    expect(line).not.toContain('only app')
  })
})
