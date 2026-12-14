// `orca bot notify`: this bot's own proactive message to the one notification target its owner chose,
// for when the owner asked to be told something without naming a connector ("send me the results").
import { botNotifyResultLine, type BotNotifyResult } from '../../shared/bots/bot-preferred-notify'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { notABotSessionLine } from '../slack/slack'
import { readMessageText } from '../slack/slack-action-args'
import { callBots } from './bot'

export const BOT_NOTIFY_HANDLERS: Record<string, CommandHandler> = {
  'bot notify': async ({ flags, client, cwd, json }) => {
    const callerSessionId = readInjectedAgentSessionId()
    if (!callerSessionId) {
      throw new RuntimeClientError('not_a_bot_session', notABotSessionLine('bot notify'))
    }
    const text = await readMessageText(flags, cwd, true)
    const answer = await callBots<BotNotifyResult>(client, 'bots.notify', {
      callerSessionId,
      text
    })
    const result = answer.result
    if (!result.ok) {
      throw new RuntimeClientError(result.refusal, botNotifyResultLine(result))
    }
    printResult(answer, json, () => botNotifyResultLine(result))
  }
}
