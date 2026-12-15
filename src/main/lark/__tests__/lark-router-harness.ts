// Shared harness for the Lark router tests: a real router over an in-memory state store.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished, vi } from 'vitest'
import { makeTestBot } from '../../bots/bot.test-fixture'
import { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import * as attachments from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { FakeLarkServer } from './fake-lark-server'
import type { LarkAppCredential } from '../lark-credential-store'
import { LarkRestClient } from '../lark-rest-client'
import { LarkRouter, type LarkRoutedMessage } from '../lark-router'
import { LarkStateStore } from '../lark-state-store'

export const APP_A = 'cli_a1b2c3d4e5f60001'
export const APP_B = 'cli_a1b2c3d4e5f60002'

export function makeApp(overrides: Partial<LarkAppCredential>): LarkAppCredential {
  return {
    appId: APP_A,
    appSecret: 'sec_test',
    region: 'feishu',
    botId: 'bot-scout',
    ownerOpenId: 'ou_owner_ada',
    botOpenId: 'ou_bot_scout',
    botName: 'Scout',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

export function createLarkRouterHarness() {
  const stores: LarkStateStore[] = []

  function setup(
    apps: LarkAppCredential[],
    options?: {
      client?: LarkRestClient
      ensureChat?: () => Promise<void>
      members?: { id: string; name: string; source: 'lark'; workspaceId?: string }[]
    }
  ) {
    const stateStore = new LarkStateStore(':memory:')
    stores.push(stateStore)
    const bot = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      members: options?.members ?? [
        { id: 'ou_member_sam', name: 'Sam', source: 'lark', workspaceId: APP_A }
      ]
    })
    const routed: LarkRoutedMessage[] = []
    const notices: { appId: string; sender: string; text: string; kind?: string }[] = []
    const paired: { appId: string; ownerOpenId: string }[] = []
    const stops: { appId: string; externalId: string }[] = []
    let nowMs = 1_700_000_000_000

    const router = new LarkRouter({
      stateStore,
      ensureChat: options?.ensureChat,
      getClient: () => options?.client ?? null,
      getApp: (id) => apps.find((a) => a.appId === id) ?? null,
      getBot: (id) => (id === bot.id ? bot : null),
      onAuthorizedMessage: async (msg) => void routed.push(msg),
      sendNotice: async (app, ev, text, kind) =>
        void notices.push({ appId: app.appId, sender: ev.senderOpenId, text, kind }),
      onOwnerPaired: async (app, ownerOpenId) =>
        void paired.push({ appId: app.appId, ownerOpenId }),
      onStopRequested: async (appId, externalId) => {
        stops.push({ appId, externalId })
        return true
      },
      now: () => nowMs
    })
    return {
      router,
      bot,
      stateStore,
      routed,
      notices,
      paired,
      stops,
      advanceMs: (ms: number) => {
        nowMs += ms
      }
    }
  }

  async function attachmentChat(options?: {
    fetchImpl?: typeof fetch
    ensureChat?: () => Promise<void>
  }) {
    const dir = mkdtempSync(join(tmpdir(), 'lark-files-'))
    const store = new AgentSessionAttachmentStore(dir, { hasSession: () => true })
    vi.spyOn(attachments, 'getAgentSessionAttachmentStore').mockReturnValue(store)
    const server = new FakeLarkServer()
    const resources = new Map<string, Buffer>()
    const messages: Record<string, unknown> = {}
    const resourceReads: string[] = []
    const app = makeApp({})
    server.registerApp({
      ...app,
      botName: 'Scout',
      botOpenId: 'ou_bot_scout',
      resources,
      messages,
      resourceReads
    })
    await server.start()
    onTestFinished(async () => {
      await server.close()
      rmSync(dir, { recursive: true, force: true })
    })
    const client = new LarkRestClient({
      ...app,
      baseUrl: server.baseUrl,
      fetchImpl: options?.fetchImpl
    })
    const dm = {
      appId: APP_A,
      senderOpenId: 'ou_member_sam',
      senderType: 'user',
      chatId: 'dm',
      chatType: 'p2p',
      mentions: [],
      messageId: 'photo',
      msgType: 'image',
      content: '{"image_key":"img"}'
    }
    return {
      ...setup([app], { client, ensureChat: options?.ensureChat }),
      dm,
      resources,
      resourceReads,
      messages,
      store
    }
  }

  return {
    setup,
    attachmentChat,
    closeAll: () => {
      for (const store of stores.splice(0)) {
        store.close()
      }
    }
  }
}
