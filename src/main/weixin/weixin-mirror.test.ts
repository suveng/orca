import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../shared/agent-session/view/chat-pane-address'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  WEIXIN_REPLY_CONTEXT_MISSING,
  WEIXIN_REPLY_CONTEXT_STALE
} from '../../shared/connector-bot-weixin-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import type { ExternalConversationLinkStore } from '../external-conversations/external-conversation-links'
import type { ConversationTurnEnd } from '../external-conversations/slack-mirror-held'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeWeixinServer } from './__tests__/fake-weixin-server'
import { WeixinBridge } from './weixin-bridge'
import type { WeixinAccountCredential } from './weixin-credential-store'
import { WeixinMirror } from './weixin-mirror'
import { WeixinProtocolClient } from './weixin-protocol-client'
import { WEIXIN_MAX_TEXT_CHARS, WEIXIN_REPLY_CONTEXT_TTL_MS } from './weixin-reply-drain'
import { WeixinStateStore } from './weixin-state-store'

const NOW = 1_700_000_000_000
const ILINK = 'ilink-1'
const OWNER = 'wxid_owner'
const SESSION = 'sess-dm-1'
const PANE_KEY = chatPaneKey(SESSION)
const WORKTREE = folderWorkspaceKey('bot-home-1')

function externalIdFor(userId: string): string {
  return `weixin:${ILINK}:${userId}`
}

describe('Weixin mirror: a turn the bound WeChat DM did not ask for', () => {
  const dirs: string[] = []
  const servers: FakeWeixinServer[] = []

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.close()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  type Binding = { messageKey: string; userId: string; contextToken: string; boundAt: number }

  async function harness(
    options: {
      bindings?: Binding[]
      ownerUserId?: string
      /** The chat the bot's Chat is bound to now; undefined leaves it bound to this WeChat DM. */
      bound?: { sessionId: string } | null
      owed?: boolean
    } = {}
  ) {
    const fake = new FakeWeixinServer()
    servers.push(fake)
    const baseUrl = await fake.start()
    const dir = mkdtempSync(join(tmpdir(), 'weixin-mirror-'))
    dirs.push(dir)
    const store = new WeixinStateStore(join(dir, 'state.json'), { persistDebounceMs: 0 })
    await store.load()
    for (const binding of options.bindings ?? []) {
      await store.bindReply(ILINK, {
        externalId: externalIdFor(binding.userId),
        messageKey: binding.messageKey,
        userId: binding.userId,
        contextToken: binding.contextToken,
        boundAt: binding.boundAt,
        messageId: Number(binding.messageKey.slice(2)) || 0
      })
    }
    const client = new WeixinProtocolClient({
      baseUrl,
      token: 'fake-token',
      allowLoopbackBase: true
    })
    const account: WeixinAccountCredential = {
      ilinkBotId: ILINK,
      botToken: 'fake-token',
      baseUrl: 'https://ilinkai.weixin.qq.com',
      botId: 'bot-scout',
      ownerUserId: options.ownerUserId ?? OWNER,
      updatedAt: 'now'
    }
    // The bot's Chat is one chat whichever DM wrote to it last, so its link names at most one.
    const boundSessions = new Map<string, string>([
      [externalIdFor(OWNER), options.bound === null ? '' : (options.bound?.sessionId ?? SESSION)]
    ])
    let watchListener: ((event: ConversationEvent) => void) | null = null
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge only calls watch, linkedChat and receipts here.
    const seam = {
      watch: (_host: unknown, listener: (event: ConversationEvent) => void) => {
        watchListener = listener
        return () => {
          watchListener = null
        }
      },
      linkedChat: (key: { externalId: string }) => {
        const sessionId = boundSessions.get(key.externalId)
        return sessionId ? { sessionId, worktreeId: WORKTREE } : null
      },
      receipts: { known: () => false }
    } as unknown as ExternalConversationSeam
    const sentIds: string[] = []
    const journal: ConnectorReplyJournal = {
      read: async () => [],
      fillOutcomes: async () => false,
      readOwed: async () => [],
      sent: async (keys) => {
        for (const key of keys) {
          sentIds.push(key.deliveryId)
        }
      }
    }
    const problems: string[] = []
    let delivered = 0
    const bridge = new WeixinBridge({
      seam: () => seam,
      host: () => ({}),
      stateStore: store,
      getClient: (id) => (id === ILINK ? client : null),
      getAccount: (id) => (id === ILINK ? account : null),
      listAccountIds: () => [ILINK],
      getBotForAccount: () => null,
      replyJournal: () => journal,
      onReplyProblem: (_id, problem) => problems.push(problem),
      onReplyDelivered: () => {
        delivered += 1
      },
      now: () => NOW
    })
    bridge.startWatching()
    return {
      fake,
      store,
      bridge,
      problems,
      sentIds,
      delivered: () => delivered,
      boundSessions,
      emit: (event: ConversationTurnEnd) => watchListener?.(event)
    }
  }

  function turnEnd(
    patch: Partial<ConversationTurnEnd> = {},
    text = 'Worker result: the deploy is healthy.',
    at = NOW
  ): ConversationTurnEnd {
    return {
      kind: 'turn-ended',
      conversation: { source: 'weixin', externalId: externalIdFor(OWNER) },
      worktreeId: WORKTREE,
      paneKey: PANE_KEY,
      turnId: 1_000,
      stopReason: 'success',
      origin: 'local',
      mirror: true,
      lastAssistantMessage: text,
      at,
      ...patch
    }
  }

  it('posts an unasked turn with the conversation’s newest context', async () => {
    const h = await harness({
      bindings: [
        { messageKey: 'm:1', userId: OWNER, contextToken: 'ctx-old', boundAt: NOW - 60_000 },
        { messageKey: 'm:2', userId: OWNER, contextToken: 'ctx-new', boundAt: NOW - 5_000 }
      ]
    })

    h.emit(turnEnd())

    await vi.waitFor(() => expect(h.fake.sentMessages()).toHaveLength(1))
    const [sent] = h.fake.sentMessages()
    expect(sent).toMatchObject({
      toUserId: OWNER,
      text: 'Worker result: the deploy is healthy.',
      contextToken: 'ctx-new'
    })
    // A stable send id, so a retry of this same chunk is recognisable to the service.
    expect(sent?.clientId).toMatch(/^wxm-[0-9a-f]{16}-0$/)
    expect(h.delivered()).toBe(1)
    expect(h.problems).toEqual([])
  })

  it('posts a replayed end of the same turn once, and the next turn again', async () => {
    const h = await harness({
      bindings: [{ messageKey: 'm:1', userId: OWNER, contextToken: 'ctx-1', boundAt: NOW - 1_000 }]
    })

    h.emit(turnEnd())
    await vi.waitFor(() => expect(h.fake.sentMessages()).toHaveLength(1))
    // The same turn end again, with a later clock but the same turn start, and once more as a restart
    // would replay it from the store: neither posts a second time.
    h.emit(turnEnd({}, 'Worker result: the deploy is healthy.', NOW + 4_000))
    h.emit(turnEnd())
    await vi.waitFor(() => expect(h.delivered()).toBe(1))
    expect(h.fake.sentMessages()).toHaveLength(1)

    // A later turn has its own claim, so it still reaches the DM.
    h.emit(turnEnd({ turnId: 2_000 }, 'Later worker result.', NOW + 10_000))
    await vi.waitFor(() => expect(h.fake.sentMessages()).toHaveLength(2))
    expect(h.fake.sentMessages()[1]?.text).toBe('Later worker result.')
  })

  it('keeps a turn without a start claimed by its end, so only one of two ends posts', async () => {
    const h = await harness({
      bindings: [{ messageKey: 'm:1', userId: OWNER, contextToken: 'ctx-1', boundAt: NOW - 1_000 }]
    })

    h.emit(turnEnd({ turnId: null }, 'Started before the watch.', NOW))
    await vi.waitFor(() => expect(h.fake.sentMessages()).toHaveLength(1))
    h.emit(turnEnd({ turnId: null }, 'Started before the watch.', NOW))
    await vi.waitFor(() => expect(h.delivered()).toBe(1))
    expect(h.fake.sentMessages()).toHaveLength(1)
  })

  it('sends nothing when the store holds no context for the conversation', async () => {
    const h = await harness()

    h.emit(turnEnd())

    await vi.waitFor(() => expect(h.problems).toEqual([WEIXIN_REPLY_CONTEXT_MISSING]))
    expect(h.fake.sentMessages()).toHaveLength(0)
  })

  it('sends nothing for a context older than a day, and nothing is borrowed', async () => {
    const h = await harness({
      bindings: [
        {
          messageKey: 'm:1',
          userId: OWNER,
          contextToken: 'ctx-stale',
          boundAt: NOW - WEIXIN_REPLY_CONTEXT_TTL_MS - 1
        }
      ]
    })

    h.emit(turnEnd())

    await vi.waitFor(() => expect(h.problems).toEqual([WEIXIN_REPLY_CONTEXT_STALE]))
    expect(h.fake.sentMessages()).toHaveLength(0)
  })

  it('never posts to a conversation that is not the confirmed owner’s', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = await harness({
      ownerUserId: 'wxid_someone_else',
      bindings: [{ messageKey: 'm:1', userId: OWNER, contextToken: 'ctx-1', boundAt: NOW - 1_000 }]
    })

    h.emit(turnEnd())

    await vi.waitFor(() =>
      expect(
        warn.mock.calls.some(([msg]) =>
          typeof msg === 'string' ? msg.includes('not the confirmed owner') : false
        )
      ).toBe(true)
    )
    expect(h.fake.sentMessages()).toHaveLength(0)
    expect(h.problems).toEqual([])
  })

  it('posts nothing once the bot’s chat is bound to another conversation', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = await harness({
      bindings: [{ messageKey: 'm:1', userId: OWNER, contextToken: 'ctx-1', boundAt: NOW - 1_000 }]
    })
    // The owner wrote from Feishu since: the chat's link names that DM, not this one.
    h.boundSessions.delete(externalIdFor(OWNER))

    h.emit(turnEnd())

    await vi.waitFor(() =>
      expect(
        warn.mock.calls.some(([msg]) =>
          typeof msg === 'string' ? msg.includes('bound elsewhere') : false
        )
      ).toBe(true)
    )
    expect(h.fake.sentMessages()).toHaveLength(0)
  })

  it('refuses an end from a chat other than the one the DM is bound to now', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = await harness({
      bindings: [{ messageKey: 'm:1', userId: OWNER, contextToken: 'ctx-1', boundAt: NOW - 1_000 }]
    })

    // A rebind while the end waited: the DM is the new chat's, so the old chat's reply stays in Orca.
    h.emit(turnEnd({ paneKey: chatPaneKey('sess-replaced') }))

    await vi.waitFor(() => expect(h.fake.sentMessages()).toHaveLength(0))
    expect(h.problems).toEqual([])
  })

  it('splits a long reply at the connector’s text cap, one stable send id per chunk', async () => {
    const h = await harness({
      bindings: [{ messageKey: 'm:1', userId: OWNER, contextToken: 'ctx-1', boundAt: NOW - 1_000 }]
    })
    const long = 'a'.repeat(WEIXIN_MAX_TEXT_CHARS + 10)

    h.emit(turnEnd({}, long))
    await vi.waitFor(() => expect(h.fake.sentMessages()).toHaveLength(2))
    const sent = h.fake.sentMessages()
    expect(sent.map((message) => message.text.length)).toEqual([WEIXIN_MAX_TEXT_CHARS, 10])
    expect(sent.map((message) => message.clientId)).toEqual([
      expect.stringMatching(/-0$/),
      expect.stringMatching(/-1$/)
    ])
    expect(h.fake.sentMessages().every((m) => m.contextToken === 'ctx-1')).toBe(true)
  })

  it('survives a refused send and posts the next turn', async () => {
    const h = await harness({
      bindings: [
        { messageKey: 'm:1', userId: OWNER, contextToken: 'ctx-1', boundAt: NOW - 2_000 },
        { messageKey: 'm:2', userId: OWNER, contextToken: 'ctx-2', boundAt: NOW - 1_000 }
      ]
    })
    h.fake.failNext('sendmessage', { kind: 'json', ret: 40001, errmsg: 'context expired' })

    h.emit(turnEnd())
    // Weixin refused that context: it is retired and the card says why, rather than retrying forever.
    await vi.waitFor(() => expect(h.problems).toEqual([WEIXIN_REPLY_CONTEXT_STALE]))
    expect(h.fake.sentMessages()).toHaveLength(0)
    expect(h.store.getReplyBinding(ILINK, 'm:2')).toBeNull()

    // The next message brings a fresh context, and the next unasked turn reaches the DM with it.
    await h.store.bindReply(ILINK, {
      externalId: externalIdFor(OWNER),
      messageKey: 'm:3',
      userId: OWNER,
      contextToken: 'ctx-3',
      boundAt: NOW + 1_000,
      messageId: 3
    })
    h.emit(turnEnd({ turnId: 2_000 }, 'Recovered answer.', NOW + 2_000))
    await vi.waitFor(() => expect(h.fake.sentMessages()).toHaveLength(1))
    expect(h.fake.sentMessages()[0]).toMatchObject({
      text: 'Recovered answer.',
      contextToken: 'ctx-3'
    })
  })

  it('does not let one account’s context answer another account’s turn', async () => {
    const h = await harness({
      bindings: [{ messageKey: 'm:1', userId: OWNER, contextToken: 'ctx-1', boundAt: NOW - 1_000 }]
    })

    // A conversation id naming another signed-in account: no client for it, so nothing is sent from
    // this one, whatever contexts this account holds.
    h.emit(turnEnd({ conversation: { source: 'weixin', externalId: 'weixin:ilink-2:wxid_owner' } }))

    await vi.waitFor(() => expect(h.problems).toEqual([]))
    expect(h.fake.sentMessages()).toHaveLength(0)
  })

  it('ignores an end with no words, and one whose run posts its result elsewhere', async () => {
    const h = await harness({
      bindings: [{ messageKey: 'm:1', userId: OWNER, contextToken: 'ctx-1', boundAt: NOW - 1_000 }]
    })

    h.emit(turnEnd({ lastAssistantMessage: '   ' }))
    h.emit(turnEnd({ turnId: 2_000, mirror: 'run-posts-feishu' }, 'Feishu owns this one.'))
    await vi.waitFor(() => expect(h.delivered()).toBe(0))
    expect(h.fake.sentMessages()).toHaveLength(0)
    // A state-only end (its answer went through the outbox) is not the mirror's either.
    h.emit(turnEnd({ turnId: 3_000, stateOnly: true }))
    await vi.waitFor(() => expect(h.fake.sentMessages()).toHaveLength(0))
  })
})

describe('WeixinMirror turnEnded', () => {
  function mirrorFor(link: ExternalConversationLink | null) {
    const released: ConversationTurnEnd[] = []
    const record = { id: 'bot-home-1', externalConversations: link ? [link] : [] }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the link index reads only the folder records named here.
    const store = {
      getWorktreeMeta: () => undefined,
      setWorktreeMeta: () => {},
      getRepos: () => [],
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => [record],
      getFolderWorkspace: () => record,
      updateFolderWorkspace: () => {}
    } as unknown as ExternalConversationLinkStore
    const mirror = new WeixinMirror({
      store,
      emitTurnEnd: (event) => {
        released.push(event)
        return true
      }
    })
    return { mirror, released }
  }

  it('releases an unasked turn of a WeChat DM link only', () => {
    const base: ExternalConversationLink = {
      source: 'weixin',
      externalId: externalIdFor(OWNER),
      sessionId: SESSION,
      agent: 'claude',
      paneKey: PANE_KEY,
      bot: { kind: 'bot-chat', botId: 'bot-scout' },
      createdAt: 100
    }
    const cases: { link: ExternalConversationLink | null; heard: boolean; released: boolean }[] = [
      { link: base, heard: false, released: true },
      // Asked for: the reply outbox owns it, so mirroring would double it.
      { link: base, heard: true, released: false },
      // The chat's link names another connector now: its own mirror (or nothing) owns the turn.
      {
        link: { ...base, source: 'lark', externalId: 'cli_a1b2c3d4e5f60001:oc_dm' },
        heard: false,
        released: false
      },
      // A WeChat conversation that is not a bot-chat DM is never mirrored.
      {
        link: { ...base, bot: { kind: 'bot', botId: 'bot-scout' } },
        heard: false,
        released: false
      },
      { link: { ...base, externalId: 'not-a-weixin-id' }, heard: false, released: false },
      { link: null, heard: false, released: false }
    ]
    const end: ConversationTurnEnd = {
      kind: 'turn-ended',
      conversation: { source: 'weixin', externalId: externalIdFor(OWNER) },
      worktreeId: WORKTREE,
      paneKey: PANE_KEY,
      turnId: null,
      stopReason: null,
      at: NOW
    }
    for (const expected of cases) {
      const { mirror, released } = mirrorFor(expected.link)
      const turn = mirror.turnEnded(SESSION, expected.heard)
      expect(turn !== null, JSON.stringify(expected.link)).toBe(expected.released)
      turn?.release(end)
      expect(released).toHaveLength(expected.released ? 1 : 0)
    }
  })
})
