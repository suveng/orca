// The turn ends and run delivery the preferred-notification tests feed the real connector bridge:
// the shapes chat-turns emits for a mirrored turn and for the bridge's direct fallback, and the run
// result delivered through the real senders. With the stage fixture, this is production minus Electron.
import { vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { AutomationRunMessage } from '../../shared/automations/automation-run-message'
import type { BotNotifyResult } from '../../shared/bots/bot-preferred-notify'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import type { EndedChatTurn } from '../external-conversations/external-conversation-ended-turn'
import type { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import {
  endMirroredTurn,
  type ChatTurnEnd
} from '../external-conversations/external-conversation-turn-ends'
import { postToPreferredNotify } from './bot-notify'
import {
  deliverBotRunResult,
  type BotRunDeliveryDependencies,
  type BotRunResult
} from './bot-run-results'
import type { runtimeBotNotify } from './bot-notify'
import { RUN_TEXT } from './bot-preferred-notify-stage.test-fixture'

export function mirroredTurnEnd(
  externalId: string,
  sessionId: string,
  read: EndedChatTurn,
  emit: (event: ConversationEvent) => void
): void {
  const ended: ChatTurnEnd['ended'] = {
    kind: 'turn-ended',
    conversation: { source: 'lark', externalId },
    worktreeId: 'folder:scout',
    paneKey: `chat:${sessionId}`,
    turnId: 10,
    stopReason: 'success',
    at: 20
  }
  const news: ChatTurnEnd['news'] = {
    kind: 'turn-ended',
    sessionId,
    outcome: 'success',
    at: 20,
    readTurn: async () => read
  }
  const end: ChatTurnEnd = {
    ended,
    news,
    agent: 'claude',
    emit,
    turnFor: () => ({}),
    workersChecked: async () => {},
    current: () => true,
    leave: { settle: () => {} }
  }
  endMirroredTurn(
    end,
    // A mirrored turn's end is released to the seam; a suppressed one is emitted directly. Both
    // reach the connector bridge the same way in production.
    { release: (event) => emit(event) },
    {
      source: 'lark',
      externalId,
      sessionId,
      agent: 'claude',
      paneKey: `chat:${sessionId}`,
      bot: { kind: 'bot-chat', botId: 'bot-scout' },
      createdAt: 1
    }
  )
}

export const runMessage = (notify?: 'preferred'): AutomationRunMessage => ({
  runId: 'run-1',
  automation: {
    id: 'automation-1',
    name: 'Nightly check',
    enabled: true,
    nextRunAt: 2,
    updatedAt: 3,
    dtstart: 1,
    rrule: 'FREQ=DAILY',
    workspaceId: null
  },
  trigger: 'scheduled',
  instructionsLength: 4,
  ...(notify ? { notify } : {})
})

export const openerWith = (notify?: 'preferred'): EndedChatTurn['opener'] => ({
  itemId: 'opener-1',
  revision: 1,
  sequence: 1,
  observedAt: 1,
  body: {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Run the nightly check.' }],
    origin: 'automation-run',
    automationRun: runMessage(notify)
  }
})

/** The end of a turn no reply outbox covers: the bridge's direct fallback posts its words into the
 *  conversation, which is what needs that conversation's turn slot (chat-turns emits this shape). */
export function directTurnEnd(
  externalId: string,
  sessionId: string,
  text: string,
  emit: (event: ConversationEvent) => void
): void {
  emit({
    kind: 'turn-ended',
    conversation: { source: 'lark', externalId },
    worktreeId: 'folder:scout',
    paneKey: `chat:${sessionId}`,
    turnId: 30,
    stopReason: 'success',
    origin: 'local',
    lastAssistantMessage: text,
    at: 40
  })
}

/** The run's own result, delivered the way the host delivers it, with the run's own words. */
export async function deliverRun(
  bot: Bot,
  delivery: ReturnType<typeof runtimeBotNotify>,
  text: string = RUN_TEXT
): Promise<{ completion: { error?: string | null }; notes: { noteId: string; text: string }[] }> {
  const notes: { noteId: string; text: string }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this branch reads only these three deps.
  const deps = {
    postPreferredNotify: (target: Bot, text: string, uuid: string): Promise<BotNotifyResult> =>
      postToPreferredNotify(delivery, { botId: target.id, text, uuid }, () => [bot]),
    noteToRun: async (_sessionId: string, noteId: string, text: string) => {
      notes.push({ noteId, text })
    }
  } as unknown as BotRunDeliveryDependencies
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliverBotRunResult reads only these fields for this branch.
  const result = {
    automation: { id: 'automation-1', name: 'Nightly check', dtstart: 1 },
    run: { id: 'run-1', trigger: 'scheduled' },
    bot,
    target: { runsIn: 'chat', resultsTo: 'preferred', letBotReact: false },
    sessionId: 'session-run',
    ended: { outcome: 'success', message: text }
  } as BotRunResult
  return { completion: await deliverBotRunResult(deps, result), notes }
}

export const textOps = (server: FakeLarkServer, text: string) =>
  server.ops.filter((op) => op.content?.includes(text))

export const waitFor = async (assert: () => void) => {
  await vi.waitFor(assert, { timeout: 5000 })
}
