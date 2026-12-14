// The stage the preferred-notification delivery tests share: two Feishu apps with different paired
// owners, a fake Feishu service, the real LarkBridge over it, an optional fake Telegram bot, and the
// runtime host the senders read. Each test file brings its own cases and closes the stage in afterEach.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type {
  ConversationEvent,
  ConversationWatchListener
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
import { LarkStateStore } from '../lark/lark-state-store'
import { FakeTelegramServer } from '../telegram/__tests__/fake-telegram-server'
import { TelegramBotApiClient } from '../telegram/telegram-bot-api'
import type { TelegramBotCredential } from '../telegram/telegram-credential-store'
import { TelegramStateStore } from '../telegram/telegram-state-store'
import { runtimeBotNotify } from './bot-notify'

export const APP_A = 'cli_a1b2c3d4e5f60001'
export const APP_B = 'cli_b1b2c3d4e5f60002'
export const DM_ADA = 'oc_dm_ada'
export const DM_BEA = 'oc_dm_bea'
const OWNER_ADA = 'ou_owner_ada'
const OWNER_BEA = 'ou_owner_bea'
const TG_TOKEN = ['500001001', `TEST_ONLY_${'b'.repeat(20)}`].join(':')
export const TG_OWNER = '500001'
export const RUN_TEXT = 'Result: 12 checks passed.'
export const ORDINARY_TEXT = 'Here is the ordinary answer.'

const dirs: string[] = []
const servers: FakeLarkServer[] = []
const telegramServers: FakeTelegramServer[] = []

/** Closes every fake service and removes every temp credential folder a harness made. */
export async function disposeHarnesses(): Promise<void> {
  for (const server of servers.splice(0)) {
    await server.close()
  }
  for (const server of telegramServers.splice(0)) {
    await server.close()
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
}

type RecordedStart = { externalId: string; botId: string; prompt: string }

/** The seam as the bridge uses it: a watch it subscribes, the starts a DM makes, and the links a
 *  mirrored turn is proven against (the DM's owner opener, the chat it is bound to now). */
export function makeSeam() {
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

export const botRecord = (preferredNotify?: Bot['preferredNotify'], telegram = false): Bot =>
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

export async function createHarness(options: { telegramOwner?: string } = {}) {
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
export async function openOwnerDm(
  server: FakeLarkServer,
  appId: string,
  chatId: string,
  text: string
) {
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
