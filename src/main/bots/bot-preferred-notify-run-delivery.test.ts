// One automation result, one chat: a run whose results go to the bot's preferred notification target
// must reach that target once and leave nothing in the conversation it ran in — not when that
// conversation is another app's owner DM, not when its DM still holds a turn slot from a reply that
// never ended, and not when that DM has been rebound. The real turn end, the real LarkBridge over a
// fake Feishu service, and the real senders are used, so this is the production path minus Electron.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type { AutomationRunMessage } from '../../shared/automations/automation-run-message'
import type { BotNotifyResult } from '../../shared/bots/bot-preferred-notify'
import type {
  ConversationEvent,
  ConversationWatchListener
} from '../external-conversations/external-conversation-events'
import type { EndedChatTurn } from '../external-conversations/external-conversation-ended-turn'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import {
  endMirroredTurn,
  type ChatTurnEnd
} from '../external-conversations/external-conversation-turn-ends'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { larkConversationExternalId } from '../lark/lark-message-text'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
import { LarkStateStore } from '../lark/lark-state-store'
import { FakeTelegramServer } from '../telegram/__tests__/fake-telegram-server'
import { TelegramBotApiClient } from '../telegram/telegram-bot-api'
import type { TelegramBotCredential } from '../telegram/telegram-credential-store'
import { TelegramStateStore } from '../telegram/telegram-state-store'
import { postToPreferredNotify, runtimeBotNotify } from './bot-notify'
import {
  deliverBotRunResult,
  type BotRunDeliveryDependencies,
  type BotRunResult
} from './bot-run-results'

const APP_A = 'cli_a1b2c3d4e5f60001'
const APP_B = 'cli_b1b2c3d4e5f60002'
const DM_ADA = 'oc_dm_ada'
const DM_BEA = 'oc_dm_bea'
const OWNER_ADA = 'ou_owner_ada'
const OWNER_BEA = 'ou_owner_bea'
const TG_TOKEN = ['500001001', `TEST_ONLY_${'b'.repeat(20)}`].join(':')
const TG_OWNER = '500001'
const RUN_TEXT = 'Result: 12 checks passed.'
const ORDINARY_TEXT = 'Here is the ordinary answer.'

const dirs: string[] = []
const servers: FakeLarkServer[] = []
const telegramServers: FakeTelegramServer[] = []

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await server.close()
  }
  for (const server of telegramServers.splice(0)) {
    await server.close()
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

type RecordedStart = { externalId: string; botId: string; prompt: string }

/** The seam as the bridge uses it: a watch it subscribes, the starts a DM makes, and the links a
 *  mirrored turn is proven against (the DM's owner opener, the chat it is bound to now). */
function makeSeam() {
  const listeners = new Set<ConversationWatchListener>()
  const starts: RecordedStart[] = []
  const links = new Map<string, ExternalConversationLink>()
  const sessionByExternalId = new Map<string, string>()
  const worktreeId = 'folder:scout'
  const seam = {
    watch: (_host: unknown, listener: ConversationWatchListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    linkedChat: (key: { source: string; externalId: string }) => {
      const sessionId = sessionByExternalId.get(key.externalId)
      return sessionId ? { sessionId, worktreeId } : null
    },
    linkForSession: (sessionId: string) => links.get(sessionId) ?? null,
    start: async (
      _host: unknown,
      key: { externalId: string },
      _deliveryId: string,
      input: { target: { botId: string }; prompt: string }
    ) => {
      starts.push({ externalId: key.externalId, botId: input.target.botId, prompt: input.prompt })
      return { conversation: key, initial: { outcome: 'accepted' as const } }
    },
    send: async () => ({ outcome: 'accepted' as const }),
    answer: async () => ({ outcome: 'accepted' as const }),
    cancel: async () => ({ outcome: 'accepted' as const }),
    emit: (event: ConversationEvent) => {
      for (const listener of listeners) {
        listener(event)
      }
    }
  }
  /** Binds a DM to a chat with its owner's opener: the proof the mirror checks before posting. */
  const linkOwnerDm = (externalId: string, sessionId: string, paneKey: string) => {
    const link: ExternalConversationLink = {
      source: 'lark',
      externalId,
      sessionId,
      agent: 'claude',
      paneKey,
      bot: { kind: 'bot-chat', botId: 'bot-scout' },
      opener: { role: 'owner', dm: true, openId: OWNER_ADA },
      createdAt: 1
    }
    links.set(sessionId, link)
    sessionByExternalId.set(externalId, sessionId)
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge calls only watch/start/linkedChat/linkForSession for these flows.
    seam: seam as unknown as ExternalConversationSeam,
    starts,
    emit: seam.emit,
    linkOwnerDm
  }
}

const botRecord = (preferredNotify?: Bot['preferredNotify'], telegram = false): Bot =>
  BotSchema.parse({
    id: 'bot-scout',
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'ws-scout',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    larkApps: [
      { appId: APP_A, region: 'feishu', botName: 'Scout', ownerOpenId: OWNER_ADA },
      { appId: APP_B, region: 'lark', botName: 'Scout Two', ownerOpenId: OWNER_BEA }
    ],
    ...(telegram
      ? { telegramBots: [{ telegramBotId: '500001001', botUsername: 'scout_notify_bot' }] }
      : {}),
    ...(preferredNotify ? { preferredNotify } : {}),
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000
  })

async function createHarness(options: { telegramOwner?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bot-notify-run-'))
  dirs.push(dir)
  const server = new FakeLarkServer()
  server.registerApp({
    appId: APP_A,
    appSecret: 'sec_a',
    botOpenId: 'ou_bot_a',
    botName: 'Scout'
  })
  server.registerApp({
    appId: APP_B,
    appSecret: 'sec_b',
    botOpenId: 'ou_bot_b',
    botName: 'Scout Two'
  })
  await server.start()
  servers.push(server)

  const credentialStore = new LarkCredentialStore(join(dir, 'apps.enc'))
  await credentialStore.saveApp({
    appId: APP_A,
    appSecret: 'sec_a',
    region: 'feishu',
    botId: 'bot-scout',
    ownerOpenId: OWNER_ADA,
    ownerChatId: DM_ADA,
    ownerName: 'Ada',
    botOpenId: 'ou_bot_a',
    botName: 'Scout'
  })
  await credentialStore.saveApp({
    appId: APP_B,
    appSecret: 'sec_b',
    region: 'lark',
    botId: 'bot-scout',
    ownerOpenId: OWNER_BEA,
    ownerChatId: DM_BEA,
    ownerName: 'Bea',
    botOpenId: 'ou_bot_b',
    botName: 'Scout Two'
  })

  const bots: Bot[] = [
    options.telegramOwner !== undefined
      ? botRecord({ connector: 'telegram', telegramBotId: '500001001' }, true)
      : botRecord({ connector: 'lark', appId: APP_B })
  ]
  const fakeSeam = makeSeam()
  const stateStore = new LarkStateStore(':memory:')
  const service = new LarkHostService({
    userDataPath: dir,
    getBots: () => bots,
    seam: () => fakeSeam.seam,
    host: () => ({}),
    credentialStore,
    stateStore,
    isEnabled: () => true,
    domainOverride: server.baseUrl,
    now: () => 1_700_000_000_000,
    connectRetryBaseMs: 20,
    outboxRetryBaseMs: 20
  })
  await service.start()
  await server.waitForClient(APP_A)
  await server.waitForClient(APP_B)

  let telegramService: FakeTelegramServer | null = null
  let telegramClient: TelegramBotApiClient | null = null
  let telegramCredential: TelegramBotCredential | null = null
  if (options.telegramOwner !== undefined) {
    telegramService = new FakeTelegramServer()
    telegramService.registerBot(TG_TOKEN, {
      id: 500001001,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_notify_bot'
    })
    const baseUrl = await telegramService.start()
    telegramServers.push(telegramService)
    telegramClient = new TelegramBotApiClient({ token: TG_TOKEN, apiBaseUrl: baseUrl })
    telegramCredential = {
      telegramBotId: '500001001',
      botToken: TG_TOKEN,
      botUsername: 'scout_notify_bot',
      botName: 'Scout',
      botId: 'bot-scout',
      ...(options.telegramOwner ? { ownerUserId: options.telegramOwner } : {}),
      updatedAt: '2026-12-14T00:00:00.000Z'
    }
  }

  // The runtime the host wires: its live connectors, read fresh by every send.
  const runtime = {
    larkHost: service,
    larkHostLifecycle: null,
    telegramHost: telegramCredential
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtimeBotNotify reads only these four members of a Telegram host.
        ({
          credentialStore: { getBot: async () => telegramCredential },
          getClient: () => telegramClient,
          stateStore: new TelegramStateStore(':memory:'),
          getPollerDiagnostics: () => null
        } as unknown as NonNullable<Parameters<typeof runtimeBotNotify>[0]['telegramHost']>)
      : null,
    telegramHostLifecycle: null,
    bots: { list: () => bots }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtimeBotNotify reads only the bot store and the two connector hosts above.
  const delivery = runtimeBotNotify(runtime as unknown as Parameters<typeof runtimeBotNotify>[0])

  return {
    server,
    service,
    credentialStore,
    bots,
    bot: bots[0]!,
    fakeSeam,
    delivery,
    telegramService
  }
}

/** An inbound owner DM opens the bridge's turn slot for that DM, as a real reply that never ended does. */
async function openOwnerDm(server: FakeLarkServer, appId: string, chatId: string, text: string) {
  await server.pushEvent(appId, 'im.message.receive_v1', {
    sender: { sender_id: { open_id: OWNER_ADA }, sender_type: 'user' },
    message: {
      message_id: `om_${chatId}_${Date.now()}`,
      chat_id: chatId,
      chat_type: 'p2p',
      message_type: 'text',
      content: JSON.stringify({ text })
    }
  })
}

/** The real end of a chat turn, as ChatTurns ends it for a turn the DM didn't ask for. */
function mirroredTurnEnd(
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

const runMessage = (notify?: 'preferred'): AutomationRunMessage => ({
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

const openerWith = (notify?: 'preferred'): EndedChatTurn['opener'] => ({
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

/** The run's own result, delivered the way the host delivers it. */
async function deliverRun(
  bot: Bot,
  delivery: ReturnType<typeof runtimeBotNotify>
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
    ended: { outcome: 'success', message: RUN_TEXT }
  } as BotRunResult
  return { completion: await deliverBotRunResult(deps, result), notes }
}

const textOps = (server: FakeLarkServer, text: string) =>
  server.ops.filter((op) => op.content?.includes(text))

const waitFor = async (assert: () => void) => {
  await vi.waitFor(assert, { timeout: 5000 })
}

describe('a preferred-notification run that ran in another app’s owner DM', () => {
  it('posts the result once to the preferred app’s owner and leaves nothing in the DM it ran in', async () => {
    const { server, bot, delivery, fakeSeam } = await createHarness()
    // The DM still holds a reply that never ended: its slot is open when the run ends.
    await openOwnerDm(server, APP_A, DM_ADA, 'status report')
    await waitFor(() =>
      expect(fakeSeam.starts.some((s) => s.prompt === 'status report')).toBe(true)
    )

    // The run's own turn ends: the preferred path owns its result, so the turn is not mirrored...
    mirroredTurnEnd(
      larkConversationExternalId(APP_A, DM_ADA),
      'session-run',
      { opener: openerWith('preferred'), lastAssistantMessage: RUN_TEXT },
      fakeSeam.emit
    )
    // ...and the run delivers its result through the preferred target.
    const { completion } = await deliverRun(bot, delivery)
    expect(completion.error).toBeUndefined()

    // B's owner DM got it exactly once.
    await waitFor(() => expect(server.ops.filter((op) => op.targetId === DM_BEA)).toHaveLength(1))
    // Nothing in the DM it ran in: no body, and no attachment either.
    expect(textOps(server, RUN_TEXT).map((op) => op.targetId)).toEqual([DM_BEA])
    expect(server.uploads).toEqual([])
  })

  it('leaves nothing in the DM it ran in even after that DM was rebound to another chat', async () => {
    const { server, bot, delivery, fakeSeam } = await createHarness()
    await openOwnerDm(server, APP_A, DM_ADA, 'status report')
    await waitFor(() => expect(fakeSeam.starts).toHaveLength(1))
    // Another chat now holds the DM (the old chat's turn never ended here).
    mirroredTurnEnd(
      larkConversationExternalId(APP_A, DM_ADA),
      'session-rebound',
      { opener: openerWith('preferred'), lastAssistantMessage: RUN_TEXT },
      fakeSeam.emit
    )
    const { completion } = await deliverRun(bot, delivery)
    expect(completion.error).toBeUndefined()
    await waitFor(() => expect(server.ops.filter((op) => op.targetId === DM_BEA)).toHaveLength(1))
    expect(textOps(server, RUN_TEXT).map((op) => op.targetId)).toEqual([DM_BEA])
  })

  it('still posts an ordinary turn’s reply in the DM it ran in, once', async () => {
    const { server, fakeSeam } = await createHarness()
    await openOwnerDm(server, APP_A, DM_ADA, 'tell me a joke')
    await waitFor(() =>
      expect(fakeSeam.starts.some((s) => s.prompt === 'tell me a joke')).toBe(true)
    )
    fakeSeam.linkOwnerDm(
      larkConversationExternalId(APP_A, DM_ADA),
      'session-other',
      'chat:session-other'
    )

    mirroredTurnEnd(
      larkConversationExternalId(APP_A, DM_ADA),
      'session-other',
      { opener: openerWith(undefined), lastAssistantMessage: ORDINARY_TEXT },
      fakeSeam.emit
    )
    // The mirror owns that turn: it is released with its words, exactly as before.
    await waitFor(() =>
      expect(server.ops.some((op) => op.content?.includes(ORDINARY_TEXT))).toBe(true)
    )
    expect(textOps(server, ORDINARY_TEXT)).toHaveLength(1)
  })

  it('sends nothing anywhere when the preferred target is unavailable, and says why', async () => {
    const { server, bot, delivery, fakeSeam, credentialStore } = await createHarness()
    // B loses its paired owner: the preferred target is not deliverable.
    await credentialStore.saveApp({
      appId: APP_B,
      appSecret: 'sec_b',
      region: 'lark',
      botId: 'bot-scout',
      botOpenId: 'ou_bot_b',
      botName: 'Scout Two'
    })
    await openOwnerDm(server, APP_A, DM_ADA, 'status report')
    await waitFor(() => expect(fakeSeam.starts).toHaveLength(1))
    mirroredTurnEnd(
      larkConversationExternalId(APP_A, DM_ADA),
      'session-run',
      { opener: openerWith('preferred'), lastAssistantMessage: RUN_TEXT },
      fakeSeam.emit
    )
    const { completion, notes } = await deliverRun(bot, delivery)

    expect(completion.error).toContain('has no paired owner yet')
    expect(notes).toHaveLength(1)
    expect(notes[0]!.noteId).toBe('result-not-posted:run-1')
    // Nothing to A (no fallback to the DM it ran in) and nothing to B.
    expect(textOps(server, RUN_TEXT)).toEqual([])
  })

  it('sends through the preferred Telegram bot instead, never the DM it ran in', async () => {
    const { server, bot, delivery, fakeSeam, telegramService } = await createHarness({
      telegramOwner: TG_OWNER
    })
    await openOwnerDm(server, APP_A, DM_ADA, 'status report')
    await waitFor(() => expect(fakeSeam.starts).toHaveLength(1))
    mirroredTurnEnd(
      larkConversationExternalId(APP_A, DM_ADA),
      'session-run',
      { opener: openerWith('preferred'), lastAssistantMessage: RUN_TEXT },
      fakeSeam.emit
    )
    const { completion } = await deliverRun(bot, delivery)
    expect(completion.error).toBeUndefined()

    const sends = (telegramService?.recordedCalls ?? []).filter(
      (call) => call.method === 'sendMessage'
    )
    expect(sends).toHaveLength(1)
    expect(Number(sends[0]!.body.chat_id)).toBe(Number(TG_OWNER))
    expect(String(sends[0]!.body.text)).toContain(RUN_TEXT)
    expect(textOps(server, RUN_TEXT)).toEqual([])
  })

  it('follows a re-paired app to its new owner instead of the old DM', async () => {
    const { server, bot, delivery, credentialStore } = await createHarness()
    // The same app is paired again by someone else: no known chat, a new trusted owner.
    await credentialStore.saveApp({
      appId: APP_B,
      appSecret: 'sec_b',
      region: 'lark',
      botId: 'bot-scout',
      ownerOpenId: 'ou_owner_cy',
      ownerName: 'Cy',
      botOpenId: 'ou_bot_b',
      botName: 'Scout Two'
    })
    const bots = [bot]
    expect(bots[0]!.preferredNotify).toEqual({ connector: 'lark', appId: APP_B })
    const { completion } = await deliverRun(bot, delivery)
    expect(completion.error).toBeUndefined()
    const sends = server.ops.filter((op) => op.content?.includes(RUN_TEXT))
    expect(sends).toHaveLength(1)
    // By open_id, as the app now knows only its new owner; never the chat the old owner used.
    expect(sends[0]!.receiveIdType).toBe('open_id')
    expect(sends[0]!.targetId).toBe('ou_owner_cy')
  })
})
