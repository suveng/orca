import { defineFixture } from '../../../component-fixtures/component-fixture'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { base } from '../bot-connectors-host-fixture'
import type { Bot, BotLarkApp } from '../../../../../shared/bot-types'
import type { ConnectorLarkAppStatus } from '../../../../../shared/connector-bot-lark-contract'
import { useAppStore } from '@/store'
import { BotLarkCard } from './BotLarkCard'

const APP_RECORD: BotLarkApp = {
  appId: 'cli_a1b2c3d4e5f60001',
  region: 'feishu',
  botName: 'Scout',
  tenantName: 'Northstar Labs',
  ownerOpenId: 'ou_owner_maya',
  ownerName: 'Maya Lin'
}

const APP_SECOND: BotLarkApp = {
  ...APP_RECORD,
  appId: 'cli_b1b2c3d4e5f60002',
  botName: 'Scout Two'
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
  larkApps: [APP_RECORD],
  members: [
    { id: 'ou_daniel', name: 'Daniel Cho', source: 'lark', workspaceId: APP_RECORD.appId },
    { id: 'ou_priya', name: 'Priya Nair', source: 'lark', workspaceId: APP_RECORD.appId }
  ]
}

const TWO_APPS: Bot = { ...INVENTED_BOT, larkApps: [APP_RECORD, APP_SECOND] }

function stubLarkHost(live: ConnectorLarkAppStatus): void {
  const prev = window.api.runtime.call
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async (args: { method: string; params?: unknown }) => {
      if (args.method === 'bots.lark.state') {
        return { ok: true, result: { ok: true, value: { apps: [live] } } }
      }
      if (args.method === 'bots.lark.people') {
        return {
          ok: true,
          result: {
            ok: true,
            value: {
              people: [
                { openId: 'ou_daniel', name: 'Daniel Cho' },
                { openId: 'ou_priya', name: 'Priya Nair' }
              ]
            }
          }
        }
      }
      return prev(args)
    }
  })
  void refreshBotLark('local')
}

function stubTwoLarkApps(): void {
  const prev = window.api.runtime.call
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async (args: { method: string; params?: unknown }) => {
      if (args.method === 'bots.lark.state') {
        return {
          ok: true,
          result: {
            ok: true,
            value: {
              apps: [APP_RECORD, APP_SECOND].map((app) => ({
                ...app,
                botId: INVENTED_BOT.id,
                groupMsgStatus: 'active',
                wsState: 'connected'
              }))
            }
          }
        }
      }
      return prev(args)
    }
  })
  void refreshBotLark('local')
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <ConfirmationDialogProvider>
      <div className="bg-background p-4">{children}</div>
    </ConfirmationDialogProvider>
  )
}

/** The card as one shot: the live app the host lists, and the bot record it belongs to. */
function larkShot(input: {
  live?: Partial<ConnectorLarkAppStatus>
  locale?: 'en' | 'zh'
  twoApps?: boolean
  bot?: Bot
}) {
  return defineFixture({
    width: 440,
    setup: () => {
      if (input.locale) {
        shotsIn(input.locale)()
      }
      if (input.twoApps) {
        stubTwoLarkApps()
        return
      }
      stubLarkHost({
        ...APP_RECORD,
        botId: INVENTED_BOT.id,
        groupMsgStatus: 'active',
        wsState: 'connected',
        ...input.live
      })
    },
    render: () => (
      <Frame>
        <BotLarkCard bot={input.bot ?? INVENTED_BOT} app={APP_RECORD} defaultOpen />
      </Frame>
    )
  })
}

const PREFERRED_APP = { ...TWO_APPS, preferredLarkAppId: APP_RECORD.appId }
const PREFERRED_ELSEWHERE = { ...TWO_APPS, preferredLarkAppId: APP_SECOND.appId }
const PREFERRED_GONE = { ...TWO_APPS, preferredLarkAppId: 'cli_cccccccccccccccc' }
const NEEDS_PAIRING: Partial<ConnectorLarkAppStatus> = {
  ownerOpenId: undefined,
  ownerName: undefined,
  pairingCode: '246810'
}

export const connected = larkShot({})

export const mentionOnly = larkShot({
  live: { groupMode: 'mention_only', groupMsgStatus: 'not_requested' }
})

export const pendingAdmin = larkShot({ live: { groupMsgStatus: 'pending_admin' } })

export const pendingVersionMentionOnly = larkShot({
  live: { groupMode: 'mention_only', groupMsgStatus: 'not_requested', activationPending: true }
})

export const failedAuth = larkShot({
  live: { wsState: 'failed', wsFailureReason: 'auth_error' }
})

export const failedRetrying = larkShot({ live: { wsState: 'failed', wsFailureReason: 'other' } })

export const reconnecting = larkShot({ live: { wsState: 'reconnecting' } })

/** Proactive messages choose one app: the preferred one says so, the other offers to become it. */
export const preferredApp = larkShot({ locale: 'en', twoApps: true, bot: PREFERRED_APP })

export const preferredElsewhere = larkShot({
  locale: 'en',
  twoApps: true,
  bot: PREFERRED_ELSEWHERE
})

export const noPreferredApp = larkShot({ locale: 'en', twoApps: true, bot: TWO_APPS })

export const preferredAppGone = larkShot({ locale: 'en', bot: PREFERRED_GONE })

/** A lone app already sends: nothing to choose (English), and the same in Chinese. */
export const onlyApp = larkShot({ locale: 'en' })

export const zhPreferredApp = larkShot({ locale: 'zh', twoApps: true, bot: PREFERRED_APP })

export const zhPreferredElsewhere = larkShot({
  locale: 'zh',
  twoApps: true,
  bot: PREFERRED_ELSEWHERE
})

export const zhPreferredAppGone = larkShot({ locale: 'zh', bot: PREFERRED_GONE })

export const zhOnlyApp = larkShot({ locale: 'zh' })

/** The preferred app the host lists without an owner: it must still be paired before it can post. */
export const preferredAppNeedsPairing = larkShot({
  locale: 'en',
  live: NEEDS_PAIRING,
  bot: PREFERRED_APP
})

export const zhPreferredAppNeedsPairing = larkShot({
  locale: 'zh',
  live: NEEDS_PAIRING,
  bot: PREFERRED_APP
})
