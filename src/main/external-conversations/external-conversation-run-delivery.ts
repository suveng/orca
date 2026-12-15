// Which automation runs deliver their own result, read from the run's recorded facts (never its text).
import {
  readAutomationRunMessage,
  type AutomationRunResultTarget
} from '../../shared/automations/automation-run-message'
import type { EndedChatTurn } from './external-conversation-ended-turn'

/** Whether this turn is an automation run whose result the preferred-notification path delivers. */
export function runNotifiesPreferred(read: EndedChatTurn): boolean {
  const body = read.opener?.body
  if (body?.kind !== 'message' || body.origin !== 'automation-run') {
    return false
  }
  return readAutomationRunMessage(body.automationRun)?.notify === 'preferred'
}

/** The result target the turn's run recorded, when it opened as an automation run that chose one. */
export function runResultTargetOf(turn: EndedChatTurn): AutomationRunResultTarget | undefined {
  const body = turn.opener?.body
  return body?.kind === 'message'
    ? readAutomationRunMessage(body.automationRun)?.resultTarget
    : undefined
}
