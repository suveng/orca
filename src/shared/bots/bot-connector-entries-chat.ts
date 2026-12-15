// The chat connectors that need an owner before use: personal Weixin accounts and WeCom bots.
import type { BotWeComLink, BotWeixinAccount } from '../bot-types'

export type ChatConnectorEntry =
  | { kind: 'wecom'; key: string; wecom: BotWeComLink; needsOwner: boolean }
  | { kind: 'weixin'; key: string; weixin: BotWeixinAccount; needsOwner: boolean }

export type ChatConnectorRow = {
  entry: ChatConnectorEntry
  title: { service: string; hints?: readonly (string | null | undefined)[] }
}

/** One row per connected WeCom bot, then one per personal Weixin account. */
export function chatConnectorRows(input: {
  wecomBots: readonly BotWeComLink[]
  weixinAccounts: readonly BotWeixinAccount[]
  weixinNeedsOwner?: (account: BotWeixinAccount) => boolean
}): ChatConnectorRow[] {
  const rows: ChatConnectorRow[] = []
  for (const entry of input.wecomBots) {
    rows.push({
      entry: {
        kind: 'wecom',
        key: `wecom:${entry.wecomBotId}`,
        wecom: entry,
        needsOwner: !entry.ownerWecomUserId
      },
      title: { service: 'WeCom', hints: [entry.botName, entry.wecomBotId] }
    })
  }
  for (const account of input.weixinAccounts) {
    rows.push({
      entry: {
        kind: 'weixin',
        key: `weixin:${account.ilinkBotId}`,
        weixin: account,
        needsOwner: input.weixinNeedsOwner?.(account) ?? false
      },
      title: { service: 'WeChat', hints: [account.botName] }
    })
  }
  return rows
}
