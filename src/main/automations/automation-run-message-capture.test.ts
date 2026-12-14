// The run's own message records where its result goes, once, at launch: a run whose results go to the
// bot's preferred notification connector says so on the message, which is what keeps its turn from
// being mirrored — and what a restart reads back. Any other target records nothing extra, so older
// runs and other destinations behave exactly as before.
import { describe, expect, it } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import { readAutomationRunMessage } from '../../shared/automations/automation-run-message'
import { captureAutomationRunMessage } from './automation-run-message-capture'

const PROMPT = 'Check the nightly build.'

function automation(resultsTo: NonNullable<Automation['bot']>['resultsTo']): Automation {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: captureAutomationRunMessage reads only the prompt, the facts it records and the bot's target.
  return {
    id: 'auto-1',
    name: 'Nightly check',
    enabled: true,
    nextRunAt: 2,
    updatedAt: 3,
    dtstart: 1,
    rrule: 'FREQ=DAILY',
    workspaceId: null,
    prompt: PROMPT,
    bot: { botId: 'bot-scout', runsIn: 'new', resultsTo }
  } as unknown as Automation
}

const run = {
  id: 'run-1',
  trigger: 'scheduled' as const,
  scheduledFor: 1,
  event: undefined
}

describe('the run message’s own record of where its result goes', () => {
  it('marks a preferred-notification result, and reads it back after a reload', () => {
    const captured = captureAutomationRunMessage(automation('preferred'), run, PROMPT, null)
    expect(captured?.notify).toBe('preferred')
    expect(readAutomationRunMessage(captured)?.notify).toBe('preferred')
  })

  it('records nothing extra for any other destination', () => {
    for (const resultsTo of ['chat', 'feishu', 'none', { channel: 'C0TEAM00001' }] as const) {
      const captured = captureAutomationRunMessage(automation(resultsTo), run, PROMPT, null)
      expect(captured?.notify).toBeUndefined()
    }
  })

  it('reads an older message that has no such field as one that names no target', () => {
    expect(readAutomationRunMessage({ runId: 'run-1' })).toBeUndefined()
    const captured = captureAutomationRunMessage(automation('feishu'), run, PROMPT, null)
    const reloaded = readAutomationRunMessage(JSON.parse(JSON.stringify(captured)))
    expect(reloaded?.notify).toBeUndefined()
    expect(reloaded?.runId).toBe('run-1')
  })
})
