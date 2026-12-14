import React from 'react'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { refreshBotTelegram } from '@/lib/bot-telegram-state'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import { base } from './bot-connectors-host-fixture'
import { BotPreferredNotify } from './BotPreferredNotify'

const APP_ONE = {
  appId: 'cli_a1b2c3d4e5f60001',
  region: 'feishu' as const,
  botName: 'Scout',
  tenantName: 'Northstar Labs',
  ownerOpenId: 'ou_owner_maya',
  ownerName: 'Maya Lin'
}
const APP_TWO = {
  ...APP_ONE,
  appId: 'cli_b1b2c3d4e5f60002',
  botName: 'Scout Two',
  tenantName: 'Globex'
}
const APP_UNPAIRED = {
  ...APP_ONE,
  appId: 'cli_c1b2c3d4e5f60003',
  botName: 'Scout Three',
  ownerOpenId: undefined
}

/** Shots fix the UI language, whatever this computer's is, so the same shot can be retaken. */
function shotsIn(locale: 'en' | 'zh'): () => void {
  return () => {
    const settings = useAppStore.getState().settings
    useAppStore.setState({ settings: settings ? { ...settings, uiLanguage: locale } : settings })
  }
}

const INVENTED_BOT: Bot = {
  ...base,
  id: 'bot-scout',
  name: 'Scout',
  slack: { appId: 'A1', teamId: 'T1' },
  larkApps: [APP_ONE, APP_TWO, APP_UNPAIRED],
  telegramBots: [
    { telegramBotId: '7000000001', botUsername: 'scout_bot', botName: 'Scout' },
    { telegramBotId: '7000000002', botUsername: 'scout_two_bot', ownerTelegramUserId: '7000000009' }
  ],
  preferredNotify: { connector: 'lark', appId: APP_TWO.appId }
}

const LIVE_APPS = [APP_ONE, APP_TWO, APP_UNPAIRED].map((app) => ({
  ...app,
  botId: 'bot-scout',
  groupMsgStatus: 'active',
  wsState: 'connected'
}))

const LIVE_TELEGRAM = {
  bots: [
    {
      telegramBotId: '7000000001',
      botId: 'bot-scout',
      botUsername: 'scout_bot',
      botName: 'Scout',
      pollState: 'connected'
    },
    {
      telegramBotId: '7000000002',
      botId: 'bot-scout',
      botUsername: 'scout_two_bot',
      botName: 'Scout Two',
      ownerTelegramUserId: '7000000009',
      ownerName: 'Maya Lin',
      pollState: 'connected'
    }
  ]
}

function stubHosts(apps: typeof LIVE_APPS = LIVE_APPS): () => void {
  const previous = window.api.runtime.call
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async (args: { method: string; params?: unknown }) => {
      if (args.method === 'bots.lark.state') {
        return { ok: true, result: { ok: true, value: { apps } } }
      }
      if (args.method === 'bots.telegram.state') {
        return { ok: true, result: { ok: true, value: LIVE_TELEGRAM } }
      }
      return previous(args)
    }
  })
  void refreshBotLark('local')
  void refreshBotTelegram('local')
  return () => Reflect.set(window.api, 'runtime', { ...window.api.runtime, call: previous })
}

function Frame({ children }: { children: React.ReactNode }) {
  return <div className="w-[420px] bg-background p-4">{children}</div>
}

/** Three Feishu apps (one preferred, one unpaired) and two Telegram bots (one unpaired), and Slack
 *  listed as reply-only: the four states the setting has to keep apart. */
export const severalTargets = defineFixture({
  width: 420,
  setup: () => {
    const restore = stubHosts()
    shotsIn('en')()
    return restore
  },
  render: () => (
    <Frame>
      <BotPreferredNotify bot={INVENTED_BOT} />
    </Frame>
  )
})

export const severalTargetsZh = defineFixture({
  width: 420,
  setup: () => {
    const restore = stubHosts()
    shotsIn('zh')()
    return restore
  },
  render: () => (
    <Frame>
      <BotPreferredNotify bot={INVENTED_BOT} />
    </Frame>
  )
})

/** The saved target was removed: it stays visible, with why, instead of another app taking over. */
export const goneTarget = defineFixture({
  width: 420,
  setup: () => {
    const restore = stubHosts()
    shotsIn('en')()
    return restore
  },
  render: () => (
    <Frame>
      <BotPreferredNotify
        bot={{
          ...INVENTED_BOT,
          preferredNotify: { connector: 'lark', appId: 'cli_d1b2c3d4e5f60004' }
        }}
      />
    </Frame>
  )
})

const REJECTED_APPS = LIVE_APPS.map((app) =>
  app.appId === APP_TWO.appId
    ? { ...app, wsState: 'failed' as const, wsFailureReason: 'auth_error' as const }
    : app
)

/** The preferred app's credentials were rejected: shown disconnected, and not selectable. */
export const disconnectedTarget = defineFixture({
  width: 420,
  setup: () => {
    const restore = stubHosts(REJECTED_APPS)
    shotsIn('en')()
    return restore
  },
  render: () => (
    <Frame>
      <BotPreferredNotify
        bot={{
          ...INVENTED_BOT,
          preferredNotify: { connector: 'lark', appId: APP_TWO.appId }
        }}
      />
    </Frame>
  )
})

/** Nothing to choose from yet: the block says what to connect, and offers no target. */
export const noTargets = defineFixture({
  width: 420,
  setup: () => shotsIn('en')(),
  render: () => (
    <Frame>
      <BotPreferredNotify
        bot={{
          ...INVENTED_BOT,
          larkApps: [],
          telegramBots: [],
          slack: null,
          preferredNotify: undefined
        }}
      />
    </Frame>
  )
})
