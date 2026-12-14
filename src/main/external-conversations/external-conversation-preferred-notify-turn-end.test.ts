// An automation run whose result goes to the bot's preferred notification connector sends it there
// and nowhere else: its own turn is not mirrored into the connector chat it ran in, so one result
// reaches one chat. A run that names no such target keeps mirroring exactly as before.
import { describe, expect, it } from 'vitest'
import type { AutomationRunMessage } from '../../shared/automations/automation-run-message'
import { captureAutomationRunMessage } from '../automations/automation-run-message-capture'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ConversationEvent } from './external-conversation-events'
import type { EndedChatTurn } from './external-conversation-ended-turn'
import type { SlackMirrorTurn } from './slack-mirror'
import type { ConversationTurnEnd } from './slack-mirror-held'
import { endMirroredTurn, type ChatTurnEnd } from './external-conversation-turn-ends'

const LINK: ExternalConversationLink = {
  source: 'lark',
  externalId: `lark:cli_a1b2c3d4e5f60001:oc_dm_owner:dm`,
  sessionId: 'session-1',
  agent: 'claude',
  paneKey: 'chat:session-1',
  bot: { kind: 'bot-chat', botId: 'bot-scout' },
  createdAt: 1
}

const runFacts = {
  id: 'automation-1',
  name: 'Nightly check',
  enabled: true,
  nextRunAt: 2,
  updatedAt: 3,
  dtstart: 1,
  rrule: 'FREQ=DAILY',
  workspaceId: null
}

const automationRun = (notify?: 'preferred'): AutomationRunMessage => ({
  runId: 'run-1',
  automation: runFacts,
  trigger: 'scheduled',
  instructionsLength: 4,
  ...(notify ? { notify } : {})
})

const readWith = (opener: EndedChatTurn['opener']): EndedChatTurn => ({
  opener,
  lastAssistantMessage: 'All clear: 12 checks passed.'
})

function harness(read: EndedChatTurn) {
  const emitted: ConversationEvent[] = []
  const released: ConversationTurnEnd[] = []
  const settled: (string | undefined)[] = []
  const mirrored: SlackMirrorTurn = {
    release: (event) => {
      released.push(event)
    }
  }
  // Typed annotations, so nothing here stands in for the real event with a cast.
  const ended: ChatTurnEnd['ended'] = {
    kind: 'turn-ended',
    conversation: { source: LINK.source, externalId: LINK.externalId },
    worktreeId: 'folder:bot-home',
    paneKey: 'chat:session-1',
    turnId: 10,
    stopReason: 'success',
    at: 20
  }
  const news: ChatTurnEnd['news'] = {
    kind: 'turn-ended',
    sessionId: 'session-1',
    outcome: 'success',
    at: 20,
    readTurn: async () => read
  }
  const end: ChatTurnEnd = {
    ended,
    news,
    agent: 'claude',
    emit: (event) => emitted.push(event),
    turnFor: () => ({}),
    workersChecked: async () => {},
    current: () => true,
    leave: { settle: (after) => settled.push(after) }
  }
  return { end, mirrored, emitted, released, settled }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('an automation run that delivers to the preferred notification connector', () => {
  it('is not mirrored into the chat it ran in, so the result lands once', async () => {
    const { end, mirrored, emitted, released } = harness(
      readWith({
        itemId: 'opener-1',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'Run the nightly check.' }],
          origin: 'automation-run',
          automationRun: automationRun('preferred')
        }
      })
    )
    endMirroredTurn(end, mirrored, LINK)
    await flush()
    expect(released).toEqual([])
    expect(emitted).toHaveLength(1)
    // No words, and marked as posted elsewhere: a connector bridge would otherwise post the result
    // into the chat the run happened in, and take that chat's waiting turn for it.
    expect(emitted[0]).toMatchObject({
      kind: 'turn-ended',
      origin: 'local',
      stateOnly: true,
      resultPostedElsewhere: true
    })
    expect('mirror' in (emitted[0] ?? {})).toBe(false)
    expect('lastAssistantMessage' in (emitted[0] ?? {})).toBe(false)
  })

  it('still suppresses after a restart, reading the run fact back from storage', async () => {
    // The message the host saved is what a restarted Orca reads; it must keep the same meaning.
    // Typed as the function's own source, so nothing stands in for a whole Automation with a cast.
    const saved: Parameters<typeof captureAutomationRunMessage>[0] = {
      id: 'automation-1',
      name: 'Nightly check',
      enabled: true,
      nextRunAt: 2,
      updatedAt: 3,
      dtstart: 1,
      rrule: 'FREQ=DAILY',
      workspaceId: null,
      prompt: 'Run the nightly check.',
      bot: { botId: 'bot-scout', runsIn: 'new', resultsTo: 'preferred' }
    }
    const captured = captureAutomationRunMessage(
      saved,
      { id: 'run-1', trigger: 'scheduled', scheduledFor: 1, event: undefined },
      'Run the nightly check.',
      null
    )
    const reloaded = JSON.parse(JSON.stringify(captured))
    const { end, mirrored, emitted, released } = harness(
      readWith({
        itemId: 'opener-1',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'Run the nightly check.' }],
          origin: 'automation-run',
          automationRun: reloaded
        }
      })
    )
    endMirroredTurn(end, mirrored, LINK)
    await flush()
    expect(released).toEqual([])
    expect(emitted[0]).toMatchObject({ stateOnly: true, resultPostedElsewhere: true })
    expect('lastAssistantMessage' in (emitted[0] ?? {})).toBe(false)
  })

  it('a run with any other result target still mirrors, as before', async () => {
    const { end, mirrored, emitted, released } = harness(
      readWith({
        itemId: 'opener-1',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'Run the nightly check.' }],
          origin: 'automation-run',
          automationRun: automationRun()
        }
      })
    )
    endMirroredTurn(end, mirrored, LINK)
    await flush()
    expect(released).toHaveLength(1)
    expect(released[0]).toMatchObject({ mirror: true })
    expect(emitted).toEqual([])
  })

  it('an ordinary turn (someone typed in Orca) still mirrors', async () => {
    const { end, mirrored, emitted, released } = harness(
      readWith({
        itemId: 'opener-2',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Hi Scout' }] }
      })
    )
    endMirroredTurn(end, mirrored, LINK)
    await flush()
    expect(released).toHaveLength(1)
    expect(emitted).toEqual([])
  })
})
