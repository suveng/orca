import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentJournalTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { AgentSessionExecutionLocation } from '../../shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ConversationEvent } from './external-conversation-events'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationLinkStore } from './external-conversation-link-index'
import { ExternalConversationSeam } from './external-conversation-seam'
import { LarkMirror } from '../lark/lark-mirror'
import { WeixinMirror } from '../weixin/weixin-mirror'

const SESSION_ID = 'bot-dm-chat-1'
const PANE_KEY = chatPaneKey(SESSION_ID)
const FOLDER_ID = 'bot-home-1'
const WORKTREE_ID = folderWorkspaceKey(FOLDER_ID)
const WEIXIN_DM = { source: 'weixin' as const, externalId: 'weixin:ilink-1:wxid_owner' }
const LARK_DM = { source: 'lark' as const, externalId: 'cli_a1b2c3d4e5f60001:oc_dm_ada' }
const OWNER_OPEN_ID = 'ou_owner_ada'
const CURSOR = { epoch: 'e1', sequence: 20 }
const FIXED_NOW = 1_800_000_000_000
const SCOPE: AgentSessionExecutionLocation = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: WORKTREE_ID,
  workspaceKind: 'folder'
}

type TurnCompletionEmit = Parameters<ConversationChat['subscribeTurnCompletions']>[0]['emit']

function messageItem(
  itemId: string,
  body: AgentJournalMessageItem,
  seq = 1
): AgentJournalRenderItem {
  return { itemId, revision: 1, sequence: seq, observedAt: seq, body }
}

// A worker's report waking the chat: mail finishing the conversation's ask, not an inbound delivery.
function reportOpener(itemId: string): AgentJournalRenderItem {
  return messageItem(itemId, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Worker report' }],
    from: {
      kind: 'agent',
      senders: [
        {
          party: { address: 'agent:worker', terminalHandle: null, orcaSessionId: null },
          name: 'Worker',
          relation: 'worker',
          toConversation: true as const
        }
      ],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'run:run-1',
        dispatchId: null,
        messages: [{ messageId: `msg-${itemId}`, runId: 'run-1', from: 'agent:worker' }]
      }
    }
  })
}

function statusRow(state: 'working' | 'done', stateStartedAt: number): AgentStatusIpcPayload {
  return {
    paneKey: PANE_KEY,
    state,
    prompt: '',
    connectionId: null,
    receivedAt: stateStartedAt,
    stateStartedAt,
    structuredHost: 'owned'
  }
}

/** A bot's Chat is one chat whichever DM wrote to it last, and its link names only that one. */
function botChatLink(
  key: { source: 'weixin' | 'lark'; externalId: string },
  options: { owner?: boolean } = {}
): ExternalConversationLink {
  return {
    ...key,
    sessionId: SESSION_ID,
    agent: 'claude',
    paneKey: PANE_KEY,
    bot: { kind: 'bot-chat', botId: 'bot-1' },
    // The Feishu DM's own mirror proves the owner from the opener its owner gate stamped.
    ...(key.source === 'lark' && options.owner !== false
      ? { opener: { role: 'owner' as const, dm: true as const, openId: OWNER_OPEN_ID } }
      : {}),
    createdAt: 100
  }
}

function createHarness(link: ExternalConversationLink) {
  const db = new OrchestrationDb(':memory:')
  let folderRecord: { id: string; externalConversations?: ExternalConversationLink[] } = {
    id: FOLDER_ID,
    externalConversations: [link]
  }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [folderRecord],
    getFolderWorkspace: (id) => (id === FOLDER_ID ? folderRecord : undefined),
    updateFolderWorkspace: (id, patch) => {
      if (id === FOLDER_ID) {
        folderRecord = { ...folderRecord, ...patch }
      }
    }
  }

  let currentRow: AgentStatusIpcPayload | null = null
  const paneListeners = new Set<(change: AgentPaneChange) => void>()
  const completionListeners = new Set<TurnCompletionEmit>()
  let activeTurnOpener: AgentJournalRenderItem | null = null
  let journalItems: AgentJournalRenderItem[] = []
  let readDone: (() => void) | null = null
  const seams: ExternalConversationSeam[] = []
  let larkMirror: LarkMirror | null = null
  let weixinMirror: WeixinMirror | null = null

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat host implements only the methods the seam exercises.
  const chat = {
    deps: {
      store: {
        getConversation: (sessionId: string) =>
          sessionId === SESSION_ID ? { currentFence: 1 } : null
      }
    },
    send: async (_caller: unknown, input: { beforeRun?: () => void }) => {
      input.beforeRun?.()
      return { ok: true as const, value: {} }
    },
    conversation: async () => ({ journal: { queuedMessages: { returned: async () => [] } } }),
    publishedWork: (sessionId: string) =>
      sessionId === SESSION_ID
        ? { working: currentRow?.state === 'working', activeTurnOpener, actionablePrompts: [] }
        : undefined,
    subscribeTurnCompletions: (subscriber: { emit: TurnCompletionEmit }) => {
      completionListeners.add(subscriber.emit)
      return () => completionListeners.delete(subscriber.emit)
    },
    journalReads: async () => ({
      operationWindow: async () => {
        const snapshot = { items: journalItems, submissions: [], cursor: CURSOR }
        readDone?.()
        return { snapshot }
      },
      canonicalItemIds: async (ids: readonly string[]) =>
        ids.map((itemId) => ({ itemId, canonicalItemId: itemId })),
      turnAttribution: async () => {
        readDone?.()
        return {
          cursor: CURSOR,
          turnItemId: 'turn-row',
          opener: activeTurnOpener ?? journalItems[0] ?? null,
          stamps: [],
          messages: activeTurnOpener ? [activeTurnOpener] : []
        }
      }
    })
  } as unknown as ConversationChat

  const host: ExternalConversationHost = {
    chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} },
    bots: {
      refusal: () => null,
      open: async () => ({ worktreeId: WORKTREE_ID, sessionId: SESSION_ID, agent: 'claude' }),
      workLinks: async () => []
    }
  }

  const seam = new ExternalConversationSeam({
    store,
    receipts: new DeliveryReceipts(() => db),
    onWorkspaceRemoved: () => () => {},
    readHookRow: (paneKey) => (paneKey === PANE_KEY ? currentRow : null),
    onAgentPaneChange: (listener) => {
      paneListeners.add(listener)
      return () => paneListeners.delete(listener)
    },
    promptsAudience: () => true,
    larkMirror: () => larkMirror,
    weixinMirror: () => weixinMirror
  })
  seams.push(seam)
  larkMirror = new LarkMirror({ store, emitTurnEnd: (event) => seam.tellTurnEnd(event) })
  weixinMirror = new WeixinMirror({ store, emitTurnEnd: (event) => seam.tellTurnEnd(event) })
  const events: ConversationEvent[] = []
  const release = seam.watch(host, (event) => {
    if (event.kind !== 'snapshot') {
      events.push(event)
    }
  })

  return {
    seam,
    host,
    events,
    store,
    /** The link stored for the chat, as the seam wrote it (re-parsed, so a stripped field is gone). */
    link: () =>
      folderRecord.externalConversations?.find(
        (entry) => entry.sessionId === SESSION_ID && entry.paneKey === PANE_KEY
      ),
    setRow: (row: AgentStatusIpcPayload | null) => {
      currentRow = row
      for (const listener of paneListeners) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ConversationEvents reads only paneKey on AgentPaneChange.
        listener({ paneKey: PANE_KEY } as AgentPaneChange)
      }
    },
    setActiveTurn: (opener: AgentJournalRenderItem | null) => {
      activeTurnOpener = opener
    },
    emitCompletion: async (input: {
      turnId: string
      opener: AgentJournalRenderItem
      outcome: AgentJournalTurnOutcome
      at: number
      assistantText?: string
      waitForJournalRead?: boolean
    }) => {
      journalItems = [
        input.opener,
        {
          itemId: `turn-row-${input.turnId}`,
          revision: 1,
          sequence: 10,
          observedAt: 10,
          body: {
            kind: 'turn',
            turnId: input.turnId,
            startedAt: input.at - 100,
            userItemId: input.opener.itemId,
            state: input.outcome === 'cancellation' ? 'interrupted' : 'completed',
            outcome: input.outcome
          }
        },
        ...(input.assistantText
          ? [
              {
                itemId: `assistant-${input.turnId}`,
                revision: 1,
                sequence: 15,
                observedAt: 15,
                body: {
                  kind: 'message' as const,
                  role: 'assistant' as const,
                  blocks: [{ type: 'text' as const, text: input.assistantText }]
                }
              }
            ]
          : [])
      ]
      let journalRead = false
      readDone = () => {
        journalRead = true
      }
      for (const emit of completionListeners) {
        emit({
          type: 'completion',
          completion: {
            scope: SCOPE,
            sessionId: SESSION_ID,
            turnId: input.turnId,
            outcome: input.outcome,
            completedAt: input.at,
            journalCursor: CURSOR
          }
        })
      }
      if (input.waitForJournalRead !== false) {
        await expect.poll(() => journalRead).toBe(true)
      }
      await new Promise((resolve) => setImmediate(resolve))
    },
    cleanup: () => {
      release()
      for (const s of seams) {
        s.dispose('connectors_disabled')
      }
      db.close()
    }
  }
}

let activeHarness: ReturnType<typeof createHarness> | null = null
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(FIXED_NOW)
})
afterEach(() => {
  activeHarness?.cleanup()
  activeHarness = null
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('a turn the chat’s bound WeChat DM did not ask for', () => {
  it('mirrors the reply of a report-woken turn to the WeChat DM', async () => {
    const harness = (activeHarness = createHarness(botChatLink(WEIXIN_DM)))
    const opener = reportOpener('report-1')

    harness.setActiveTurn(opener)
    harness.setRow(statusRow('working', 1_000))
    expect(harness.events).toEqual([])

    harness.setRow(statusRow('done', 2_000))
    await harness.emitCompletion({
      turnId: 'turn-report-1',
      opener,
      outcome: 'success',
      at: 2_000,
      assistantText: 'Worker result: the deploy is healthy.'
    })

    const ends = harness.events.filter((event) => event.kind === 'turn-ended')
    expect(ends).toHaveLength(1)
    expect(ends[0]).toMatchObject({
      kind: 'turn-ended',
      conversation: { source: 'weixin', externalId: WEIXIN_DM.externalId },
      worktreeId: WORKTREE_ID,
      paneKey: PANE_KEY,
      mirror: true,
      lastAssistantMessage: 'Worker result: the deploy is healthy.'
    })
  })

  it('does not mirror a turn that answered an inbound delivery', async () => {
    const harness = (activeHarness = createHarness(botChatLink(WEIXIN_DM)))
    const opener = reportOpener('asked-1')

    const delivery = await harness.seam.send(harness.host, WEIXIN_DM, 'wx:ilink-1:m:501', {
      text: 'check deploy'
    })
    expect(delivery.outcome).toBe('accepted')

    harness.setActiveTurn(opener)
    harness.setRow(statusRow('working', 3_000))
    harness.setRow(statusRow('done', 4_000))
    await harness.emitCompletion({
      turnId: 'turn-asked-1',
      opener,
      outcome: 'success',
      at: 4_000,
      assistantText: 'Asked answer.'
    })

    const ended = harness.events.filter((event) => event.kind === 'turn-ended')
    expect(ended.length).toBeGreaterThan(0)
    for (const event of ended) {
      expect(event).not.toHaveProperty('mirror')
    }
  })

  it('hands the same chat’s unasked turn to Feishu once the owner has written from Feishu', async () => {
    const harness = (activeHarness = createHarness(botChatLink(LARK_DM)))
    const opener = reportOpener('report-switched')

    harness.setActiveTurn(opener)
    harness.setRow(statusRow('working', 1_000))
    harness.setRow(statusRow('done', 2_000))
    await harness.emitCompletion({
      turnId: 'turn-switched',
      opener,
      outcome: 'success',
      at: 2_000,
      assistantText: 'Only Feishu may see this.'
    })

    // One mirror answers: the DM the link names now. The WeChat DM hears nothing about it.
    const mirrored = harness.events.filter(
      (event) => event.kind === 'turn-ended' && event.mirror !== undefined
    )
    expect(mirrored).toHaveLength(1)
    expect(mirrored[0]).toMatchObject({
      conversation: { source: 'lark', externalId: LARK_DM.externalId },
      mirror: true
    })
    expect(
      harness.events.some(
        (event) => event.kind === 'turn-ended' && event.conversation.source === 'weixin'
      )
    ).toBe(false)
  })

  it('keeps an unasked turn in Orca when the chat’s link is a Feishu DM without its owner', async () => {
    const harness = (activeHarness = createHarness(botChatLink(LARK_DM, { owner: false })))
    harness.setActiveTurn(reportOpener('report-member'))
    harness.setRow(statusRow('working', 1_000))
    harness.setRow(statusRow('done', 2_000))
    await harness.emitCompletion({
      turnId: 'turn-member',
      opener: reportOpener('report-member'),
      outcome: 'success',
      at: 2_000,
      assistantText: 'Private to the chat in Orca.',
      waitForJournalRead: false
    })

    expect(harness.link()?.source).toBe('lark')
    // Nobody's mirror released it: the reply stays in the chat it was written in.
    expect(
      harness.events.some((event) => event.kind === 'turn-ended' && event.mirror !== undefined)
    ).toBe(false)
    expect(
      harness.events.some(
        (event) => event.kind === 'turn-ended' && event.conversation.source === 'weixin'
      )
    ).toBe(false)
  })
})
