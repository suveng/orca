// `bots.lark.postOwner`: who may ask a bot to message its owner, and which host posts it.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { BotLarkPostOwner } from '../../../../shared/rpc-contract/bots-connector-setup-params'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { LarkOwnerDmPostResult } from '../../../../shared/connector-bot-lark-contract'
import type { RpcContext } from '../core'
import { BOT_LARK_METHODS } from './bots-lark'

const APP_ID = 'cli_a1b2c3d4e5f60001'
/** A chat in the bot's home: how `bots.lark.postOwner` recognises the caller's chat as a bot's. */
const BOT_CHAT = 'sess-bot-scout-home'

const bots: Bot[] = [
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Bot record for RPC unit tests
  {
    id: 'bot-scout',
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'ws-scout',
    larkApps: [
      {
        appId: APP_ID,
        region: 'feishu',
        botName: 'Scout',
        ownerOpenId: 'ou_owner_maya'
      }
    ],
    members: []
  } as unknown as Bot
]

function installBotChatSessions(): void {
  const store = {
    getConversation: (sessionId: string) =>
      sessionId === BOT_CHAT ? { location: { workspaceId: folderWorkspaceKey('ws-scout') } } : null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botOfSession reads only deps.store.getConversation(id).location.workspaceId.
  setStructuredAgentSessionHost({ deps: { store } } as unknown as StructuredAgentSessionHost)
}

async function callMethod<T>(name: string, params: unknown, ctx: RpcContext): Promise<T> {
  const method = BOT_LARK_METHODS.find((m) => m.name === name)
  if (!method) {
    throw new Error(`Missing RPC method ${name}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dynamic RPC dispatch by name in unit test
  return (method.handler as (p: unknown, c: RpcContext) => Promise<T>)(params, ctx)
}

/** Only the runtime ports this method reads: the host's owner post and the bots it may post for. */
function contextWith(
  postToBotOwner: (input: {
    botId: string
    text: string
    to?: string
    appId?: string
  }) => Promise<LarkOwnerDmPostResult>,
  extra: { larkHostLifecycle?: unknown; pairedDeviceId?: string; noHost?: true } = {}
): RpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these runtime ports.
  return {
    ...(extra.pairedDeviceId ? { pairedDeviceId: extra.pairedDeviceId } : {}),
    runtime: {
      larkHost: extra.noHost ? null : { postToBotOwner },
      bots: { list: () => bots, assertEnabled: () => {} },
      ...(extra.larkHostLifecycle ? { larkHostLifecycle: extra.larkHostLifecycle } : {})
    }
  } as unknown as RpcContext
}

afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
})

describe('bots.lark.postOwner', () => {
  it('posts to the paired owner only from a bot chat on this host, never from another chat or a paired device', async () => {
    installBotChatSessions()
    const post = vi.fn(async () => ({ ok: true as const, appId: APP_ID, chatId: 'oc_dm_ada' }))
    const ctx = contextWith(post)
    expect(
      await callMethod(
        'bots.lark.postOwner',
        { callerSessionId: BOT_CHAT, text: 'nightly check is green', to: '@owner', appId: APP_ID },
        ctx
      )
    ).toEqual({ ok: true, appId: APP_ID, chatId: 'oc_dm_ada' })
    expect(post).toHaveBeenCalledWith({
      botId: 'bot-scout',
      text: 'nightly check is green',
      to: '@owner',
      appId: APP_ID
    })

    // A chat outside a bot's home, and a paired device (whose session ids name chats on another host).
    await expect(
      callMethod('bots.lark.postOwner', { callerSessionId: 'sess-elsewhere', text: 'hello' }, ctx)
    ).rejects.toThrow("Run this from a bot's chat.")
    await expect(
      callMethod(
        'bots.lark.postOwner',
        { callerSessionId: BOT_CHAT, text: 'hello' },
        { ...ctx, pairedDeviceId: 'device-phone' }
      )
    ).rejects.toThrow("Run this from a bot's chat.")
    expect(post).toHaveBeenCalledTimes(1)

    // The caller chat and non-empty text are required; the destination and app are named only when given.
    const method = BOT_LARK_METHODS.find((entry) => entry.name === 'bots.lark.postOwner')
    expect(method?.share).toBe('not-shared')
    expect(BotLarkPostOwner.safeParse({ text: 'hello' }).success).toBe(false)
    expect(BotLarkPostOwner.safeParse({ callerSessionId: BOT_CHAT, text: '   ' }).success).toBe(
      false
    )
    expect(BotLarkPostOwner.safeParse({ callerSessionId: BOT_CHAT, text: 'hello' }).success).toBe(
      true
    )
  })

  it('starts the Lark host on demand for a post, and refuses when it cannot start', async () => {
    installBotChatSessions()
    const posted: unknown[] = []
    const readyHost = {
      postToBotOwner: async (input: unknown) => {
        posted.push(input)
        return { ok: true as const, appId: APP_ID, chatId: 'oc_dm_ada' }
      }
    }
    const withLifecycle = (ensureStarted: () => Promise<unknown>): RpcContext =>
      contextWith((input) => readyHost.postToBotOwner(input), {
        noHost: true,
        larkHostLifecycle: {
          ensureStarted,
          startIfConfigured: async () => null,
          recoverWith: async () => ({ status: 'failed', reason: 'host_start_failed' }),
          credentialFilePath: () => ''
        }
      })

    // Not up yet: the lifecycle starts it, and the post goes through the host it returned.
    expect(
      await callMethod(
        'bots.lark.postOwner',
        { callerSessionId: BOT_CHAT, text: 'nightly check is green' },
        withLifecycle(async () => ({ status: 'ready', host: readyHost }))
      )
    ).toEqual({ ok: true, appId: APP_ID, chatId: 'oc_dm_ada' })
    expect(posted).toHaveLength(1)

    // A cached startup failure is retried, and reported rather than posted.
    const attempts: string[] = []
    const failed = await callMethod(
      'bots.lark.postOwner',
      { callerSessionId: BOT_CHAT, text: 'nightly check is green' },
      withLifecycle(async () => {
        attempts.push('start')
        return { status: 'failed', reason: 'credentials_unreadable' }
      })
    )
    expect(failed).toEqual({
      ok: false,
      refusal: 'connector_start_failed',
      error: 'credentials_unreadable'
    })
    expect(attempts).toEqual(['start'])
    expect(posted).toHaveLength(1)

    // Nothing to start and no host: the connector is off, with no post.
    const off = await callMethod(
      'bots.lark.postOwner',
      { callerSessionId: BOT_CHAT, text: 'nightly check is green' },
      withLifecycle(async () => ({ status: 'off' }))
    )
    expect(off).toEqual({ ok: false, refusal: 'connector_off' })
    expect(posted).toHaveLength(1)

    // An explicitly blank recipient is bad input, never "the owner".
    await expect(
      callMethod(
        'bots.lark.postOwner',
        { callerSessionId: BOT_CHAT, text: 'nightly check is green', to: '' },
        withLifecycle(async () => ({ status: 'ready', host: readyHost }))
      )
    ).rejects.toThrow('Name the owner to send to.')
    expect(posted).toHaveLength(1)
  })
})
