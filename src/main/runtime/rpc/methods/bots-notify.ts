// `bots.notify`: a bot's own proactive message to the one notification target it saved, or why
// nothing was sent. The host resolves the target again at this moment; the caller names no one.
import type { BotNotifyResult } from '../../../../shared/bots/bot-preferred-notify'
import { BotNotifyPost } from '../../../../shared/rpc-contract/bots-connector-setup-params'
import { postToPreferredNotify, runtimeBotNotify } from '../../../bots/bot-notify'
import { botOfSession } from '../../../bots/bot-session-tabs'
import { defineMethod, InvalidArgumentError } from '../core'

export const BOT_NOTIFY_METHODS = [
  defineMethod({
    name: 'bots.notify',
    permission: 'workspace',
    share: 'not-shared',
    params: BotNotifyPost,
    handler: async ({ callerSessionId, text }, ctx): Promise<BotNotifyResult> => {
      const { runtime, pairedDeviceId } = ctx
      runtime.bots.assertEnabled()
      // A session id names a chat only on its own host.
      const bot = pairedDeviceId === undefined ? botOfSession(runtime.bots, callerSessionId) : null
      if (!bot) {
        throw new InvalidArgumentError("Run this from a bot's chat.")
      }
      return postToPreferredNotify(runtimeBotNotify(runtime), { botId: bot.id, text }, () =>
        runtime.bots.list()
      )
    }
  })
]
