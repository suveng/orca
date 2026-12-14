// `bots.update` and the bot's preferred notification target: one Feishu / Lark app or Telegram bot,
// saved only for the owner and only while it is connected, switched on and paired with them; a
// Feishu / Lark choice moves the preferred app with it, and older records are never quietly given
// a cross-connector target they didn't choose.
import { describe, expect, it } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { applyBotUpdates } from '../../../../shared/rpc-contract/bots-params'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import type { RpcContext } from '../core'
import { updateBot } from './bots-update'

const APP_A = 'cli_a1b2c3d4e5f60001'
const APP_B = 'cli_b1b2c3d4e5f60002'
const TG = '7000000001'

type Hosts = {
  lark?: Record<string, string | undefined>
  telegram?: Record<string, string | undefined>
  larkOn?: boolean
  telegramOn?: boolean
  /** The host says the app's service rejects its credentials. */
  usable?: boolean
}

function ownerContext(bot: Bot, hosts: Hosts = {}): { ctx: RpcContext; saved: () => Bot } {
  let saved = bot
  const larkOwners = hosts.lark ?? { [APP_A]: 'ou_owner', [APP_B]: 'ou_owner' }
  const telegramOwners = hosts.telegram ?? { [TG]: '7000000009' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this path reads the bot store and a target's credential only.
  const ctx = {
    runtime: {
      bots: {
        list: () => [saved],
        update: async (_botId: string, edit: (current: Bot) => Partial<Bot>) => {
          saved = applyBotUpdates(saved, edit(saved))
          return saved
        }
      },
      larkHost:
        hosts.larkOn === false
          ? null
          : {
              isEnabled: () => true,
              wsManager: {
                getConnectionState: () => (hosts.usable === false ? 'failed' : 'connected'),
                getFailureReason: () => (hosts.usable === false ? 'auth_error' : undefined)
              },
              credentialStore: {
                getApp: async (appId: string) =>
                  appId in larkOwners ? { appId, ownerOpenId: larkOwners[appId] } : null
              }
            },
      larkHostLifecycle: null,
      telegramHost:
        hosts.telegramOn === false
          ? null
          : {
              credentialStore: {
                getBot: async (telegramBotId: string) =>
                  telegramBotId in telegramOwners
                    ? { telegramBotId, ownerUserId: telegramOwners[telegramBotId] }
                    : null
              }
            },
      telegramHostLifecycle: null
    }
  } as unknown as RpcContext
  return { ctx, saved: () => saved }
}

const bound = (): Bot =>
  makeTestBot({
    id: 'bot-scout',
    name: 'Scout',
    larkApps: [
      { appId: APP_A, region: 'lark' },
      { appId: APP_B, region: 'lark' }
    ],
    telegramBots: [{ telegramBotId: TG, botUsername: 'scout_bot' }]
  })

describe('choosing a bot’s preferred notification connector through bots.update', () => {
  it('saves a connected, paired Feishu app, and makes it the preferred app too', async () => {
    const { ctx, saved } = ownerContext(bound())
    await updateBot(
      { botId: 'bot-scout', updates: { preferredNotify: { connector: 'lark', appId: APP_B } } },
      ctx
    )
    expect(saved().preferredNotify).toEqual({ connector: 'lark', appId: APP_B })
    expect(saved().preferredLarkAppId).toBe(APP_B)
  })

  it('saves a paired Telegram bot without touching the Feishu app choice', async () => {
    const { ctx, saved } = ownerContext(
      makeTestBot({
        id: 'bot-scout',
        name: 'Scout',
        larkApps: [{ appId: APP_A, region: 'lark' }],
        preferredLarkAppId: APP_A,
        telegramBots: [{ telegramBotId: TG, botUsername: 'scout_bot' }]
      })
    )
    await updateBot(
      {
        botId: 'bot-scout',
        updates: { preferredNotify: { connector: 'telegram', telegramBotId: TG } }
      },
      ctx
    )
    expect(saved().preferredNotify).toEqual({ connector: 'telegram', telegramBotId: TG })
    expect(saved().preferredLarkAppId).toBe(APP_A)
  })

  it('moves a Feishu notification target with the preferred app, and clears both', async () => {
    const { ctx, saved } = ownerContext(bound())
    await updateBot(
      { botId: 'bot-scout', updates: { preferredNotify: { connector: 'lark', appId: APP_A } } },
      ctx
    )
    await updateBot({ botId: 'bot-scout', updates: { preferredLarkAppId: APP_B } }, ctx)
    expect(saved().preferredNotify).toEqual({ connector: 'lark', appId: APP_B })
    await updateBot({ botId: 'bot-scout', updates: { preferredLarkAppId: null } }, ctx)
    expect(saved().preferredNotify).toBeUndefined()
    expect(saved().preferredLarkAppId).toBeUndefined()
  })

  it('does not revive a cleared target when a Feishu app is chosen afterwards', async () => {
    const { ctx, saved } = ownerContext(bound())
    await updateBot(
      { botId: 'bot-scout', updates: { preferredNotify: { connector: 'lark', appId: APP_A } } },
      ctx
    )
    // None turns the notification target off; the app choice stays, as it still serves Feishu results.
    await updateBot({ botId: 'bot-scout', updates: { preferredNotify: null } }, ctx)
    expect(saved().preferredNotify).toBeUndefined()
    expect(saved().preferredLarkAppId).toBe(APP_A)
    // Picking another app on the app card must not turn notifications back on by itself.
    await updateBot({ botId: 'bot-scout', updates: { preferredLarkAppId: APP_B } }, ctx)
    expect(saved().preferredNotify).toBeUndefined()
    expect(saved().preferredLarkAppId).toBe(APP_B)
  })

  it('clears the target with null', async () => {
    const { ctx, saved } = ownerContext(
      makeTestBot({
        id: 'bot-scout',
        name: 'Scout',
        telegramBots: [{ telegramBotId: TG, botUsername: 'scout_bot' }],
        preferredNotify: { connector: 'telegram', telegramBotId: TG }
      })
    )
    await updateBot({ botId: 'bot-scout', updates: { preferredNotify: null } }, ctx)
    expect(saved().preferredNotify).toBeUndefined()
  })

  it('refuses an unpaired app or bot, keeping the earlier choice', async () => {
    const { ctx, saved } = ownerContext(bound(), {
      lark: { [APP_A]: 'ou_owner', [APP_B]: undefined },
      telegram: { [TG]: undefined }
    })
    await updateBot(
      { botId: 'bot-scout', updates: { preferredNotify: { connector: 'lark', appId: APP_A } } },
      ctx
    )
    await expect(
      updateBot(
        { botId: 'bot-scout', updates: { preferredNotify: { connector: 'lark', appId: APP_B } } },
        ctx
      )
    ).rejects.toThrow(/has no paired owner yet/)
    await expect(
      updateBot(
        {
          botId: 'bot-scout',
          updates: { preferredNotify: { connector: 'telegram', telegramBotId: TG } }
        },
        ctx
      )
    ).rejects.toThrow(/has no paired owner yet/)
    expect(saved().preferredNotify).toEqual({ connector: 'lark', appId: APP_A })
  })

  it('refuses an app the bot is not connected to, and a connector switched off', async () => {
    const { ctx, saved } = ownerContext(bound())
    await expect(
      updateBot(
        {
          botId: 'bot-scout',
          updates: { preferredNotify: { connector: 'lark', appId: 'cli_cccccccccccccccc' } }
        },
        ctx
      )
    ).rejects.toThrow(/isn’t connected to this bot/)
    const off = ownerContext(bound(), { larkOn: false })
    await expect(
      updateBot(
        { botId: 'bot-scout', updates: { preferredNotify: { connector: 'lark', appId: APP_A } } },
        off.ctx
      )
    ).rejects.toThrow(/is off on this computer/)
    expect(saved().preferredNotify).toBeUndefined()
    expect(off.saved().preferredNotify).toBeUndefined()
  })

  it('refuses a teammate’s copy', async () => {
    const { ctx, saved } = ownerContext(bound())
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botShareScopeOf reads only callerScope.kind.
    const teammate = { ...ctx, callerScope: { kind: 'bot-share' } } as unknown as RpcContext
    await expect(
      updateBot(
        { botId: 'bot-scout', updates: { preferredNotify: { connector: 'lark', appId: APP_A } } },
        teammate
      )
    ).rejects.toThrow(/Only the owner can change connector bindings/)
    expect(saved().preferredNotify).toBeUndefined()
  })

  it('leaves an older record (preferred app only) without a notification target', async () => {
    const { ctx, saved } = ownerContext(
      makeTestBot({
        id: 'bot-scout',
        name: 'Scout',
        larkApps: [
          { appId: APP_A, region: 'lark' },
          { appId: APP_B, region: 'lark' }
        ],
        preferredLarkAppId: APP_A
      })
    )
    await updateBot({ botId: 'bot-scout', updates: { paused: true } }, ctx)
    expect(saved().preferredNotify).toBeUndefined()
    expect(saved().preferredLarkAppId).toBe(APP_A)
    // Nor does changing the app on that older record: no ordinary save may turn it on.
    await updateBot({ botId: 'bot-scout', updates: { preferredLarkAppId: APP_B } }, ctx)
    expect(saved().preferredNotify).toBeUndefined()
  })

  it('keeps a Telegram target when the Feishu app choice changes', async () => {
    const { ctx, saved } = ownerContext(
      makeTestBot({
        id: 'bot-scout',
        name: 'Scout',
        larkApps: [
          { appId: APP_A, region: 'lark' },
          { appId: APP_B, region: 'lark' }
        ],
        preferredLarkAppId: APP_A,
        telegramBots: [{ telegramBotId: TG, botUsername: 'scout_bot' }],
        preferredNotify: { connector: 'telegram', telegramBotId: TG }
      })
    )
    await updateBot({ botId: 'bot-scout', updates: { preferredLarkAppId: APP_B } }, ctx)
    expect(saved().preferredNotify).toEqual({ connector: 'telegram', telegramBotId: TG })
    expect(saved().preferredLarkAppId).toBe(APP_B)
  })

  it('refuses to save a target whose service rejected its credentials', async () => {
    const rejected = ownerContext(bound(), { usable: false })
    await expect(
      updateBot(
        { botId: 'bot-scout', updates: { preferredNotify: { connector: 'lark', appId: APP_A } } },
        rejected.ctx
      )
    ).rejects.toThrow(/isn’t accepting its saved credentials/)
    expect(rejected.saved().preferredNotify).toBeUndefined()
    // A saved target that later stops working stays as it is: the setting shows the reason instead
    // of moving the choice somewhere else.
    const kept = ownerContext(
      makeTestBot({
        id: 'bot-scout',
        name: 'Scout',
        larkApps: [{ appId: APP_A, region: 'lark' }],
        preferredLarkAppId: APP_A,
        preferredNotify: { connector: 'lark', appId: APP_A }
      }),
      { usable: false }
    )
    await updateBot({ botId: 'bot-scout', updates: { paused: true } }, kept.ctx)
    expect(kept.saved().preferredNotify).toEqual({ connector: 'lark', appId: APP_A })
  })
})
