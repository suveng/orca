// An automation run's final message sent to the bot's one preferred notification target: the app or
// account its owner chose for proactive news. Nothing else posts this result: the turn's own mirror
// stays silent for such a run (external-conversation-turn-ends), so it lands in one chat, once.
import type { Bot } from '../../shared/bot-types'
import { botNotifyResultLine, type BotNotifyResult } from '../../shared/bots/bot-preferred-notify'
import { CONNECTOR_CLIENT_LIMITS } from '../../shared/connectors/connector-cloud-contract'
import { capAnswer } from '../connector-cloud/connector-snapshot'

const COPY = {
  failed: "The result couldn't be sent to the bot's preferred notification connector."
}

/** How the result path reaches the bot's preferred notification target. */
export type PreferredNotifyDelivery = {
  postPreferredNotify(bot: Bot, text: string, uuid: string): Promise<BotNotifyResult>
}

/** Where an unposted result shows, in the run's own conversation. */
type PreferredNotifyNotes = {
  noteToRun(sessionId: string, noteId: string, text: string): Promise<unknown>
}

/** Sends a run's final message to the bot's preferred target; the error when it could not, else
 *  undefined. A refused target keeps the run's own result and says what to fix. */
export async function deliverPreferredNotifyResult(
  deps: PreferredNotifyDelivery & PreferredNotifyNotes,
  input: { bot: Bot; sessionId: string; runId: string; message: string }
): Promise<string | undefined> {
  const text = capAnswer(input.message, CONNECTOR_CLIENT_LIMITS.maxLastAssistantMessageBytes)
  const posted = await deps.postPreferredNotify(input.bot, text, `run-result:${input.runId}`)
  if (posted.ok) {
    return undefined
  }
  const error = botNotifyResultLine(posted) || COPY.failed
  await deps
    .noteToRun(input.sessionId, `result-not-posted:${input.runId}`, error)
    .catch((noteError: unknown) =>
      console.warn('[bots] could not note an unposted result in its run', noteError)
    )
  return error
}
