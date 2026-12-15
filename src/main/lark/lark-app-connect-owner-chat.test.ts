// The owner's DM chat id belongs to that owner: a re-save keeps it for the same owner and never
// carries it to another one, even when a pairing lands while the save is in flight.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'
import { BOT_LARK_METHODS } from '../runtime/rpc/methods/bots-lark'
import type { RpcContext } from '../runtime/rpc/core'

const APP_ID = 'cli_a1b2c3d4e5f60001'
const APP_SECRET = 'sec_never_leak_9999'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const OWNER_A = { openId: 'ou_owner_maya', chatId: 'oc_dm_maya', name: 'Maya Lin' }

async function callMethod<T>(name: string, params: unknown, ctx: RpcContext): Promise<T> {
  const method = BOT_LARK_METHODS.find((m) => m.name === name)
  if (!method) {
    throw new Error(`Missing RPC method ${name}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dynamic RPC dispatch by name in unit test
  return (method.handler as (p: unknown, c: RpcContext) => Promise<T>)(params, ctx)
}

describe('the Lark owner DM chat id', () => {
  let tmpDir: string
  let previousSecretStore: PropertyDescriptor | undefined
  let store: LarkCredentialStore
  let host: LarkHostService
  let bots: Bot[]
  let ctx: RpcContext

  const connectManual = (params: Record<string, unknown>) =>
    callMethod<{ ok: boolean; value?: { status: string } }>(
      'bots.lark.connectManual',
      { botId: 'bot-scout', region: 'feishu', appId: APP_ID, appSecret: APP_SECRET, ...params },
      ctx
    )

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-lark-owner-chat-'))
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (plaintext) => Buffer.from(plaintext, 'utf-8'),
      decryptString: (ciphertext) => ciphertext.toString('utf-8')
    })
    store = new LarkCredentialStore(join(tmpDir, 'lark-apps.enc'))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Bot record for RPC unit tests
    bots = [{ id: 'bot-scout', hostId: 'local', folder: 'scout', larkApps: [] } as unknown as Bot]
    host = new LarkHostService({
      userDataPath: tmpDir,
      credentialStore: store,
      stateStore: new LarkStateStore(join(tmpDir, 'lark-state.json')),
      getBots: () => bots,
      seam: () => null,
      host: () => ({}),
      connectRetryBaseMs: 25
    })
    vi.spyOn(host.wsManager, 'connectApp').mockResolvedValue(true)
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValue({
      status: 'connected',
      groupMsgStatus: 'active'
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext around the real host
    ctx = {
      runtime: {
        larkHost: host,
        bots: {
          list: () => bots,
          update: async (id: string, updater: (saved: Bot) => Partial<Bot>) => {
            bots = bots.map((b) => (b.id === id ? { ...b, ...updater(b) } : b))
            return bots.find((b) => b.id === id)
          }
        }
      }
    } as unknown as RpcContext
  })

  afterEach(() => {
    if (previousSecretStore) {
      Object.defineProperty(globalThis, SECRET_STORE_SLOT, previousSecretStore)
    } else {
      Reflect.deleteProperty(globalThis, SECRET_STORE_SLOT)
    }
    vi.restoreAllMocks()
    host.stop()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('keeps it for the same owner, folds in one the pairing writes mid-save, and never lends it to another owner', async () => {
    vi.spyOn(LarkRestClient.prototype, 'getApplicationCreator').mockResolvedValue({
      creatorId: OWNER_A.openId
    })
    await connectManual({})
    // The owner replies once, which is what teaches the host the owner's DM chat id.
    await host.updateAppMetadata(APP_ID, { ownerChatId: OWNER_A.chatId })
    expect((await store.getApp(APP_ID))?.ownerChatId).toBe(OWNER_A.chatId)

    // Rotating the Secret in place keeps the same owner, so it keeps their chat id.
    await connectManual({ appSecret: 'sec_rotated', replaceAppId: APP_ID })
    expect(await store.getApp(APP_ID)).toMatchObject({
      appSecret: 'sec_rotated',
      ownerOpenId: OWNER_A.openId,
      ownerChatId: OWNER_A.chatId
    })

    // A pairing that lands while this save waits for the write lock keeps its chat id too.
    const guarded = store.saveAppGuarded.bind(store)
    vi.spyOn(store, 'saveAppGuarded').mockImplementationOnce(async (input, guard) => {
      await host.updateAppMetadata(APP_ID, { ownerChatId: 'oc_dm_maya_late' })
      return guarded(input, guard)
    })
    await connectManual({ appSecret: 'sec_rotated_again', replaceAppId: APP_ID })
    expect((await store.getApp(APP_ID))?.ownerChatId).toBe('oc_dm_maya_late')

    // Another owner takes the app: the previous owner's chat id is not carried over.
    vi.spyOn(LarkRestClient.prototype, 'getApplicationCreator').mockResolvedValue(null)
    await connectManual({ ownerOpenId: 'ou_owner_bea', ownerName: 'Bea Ruiz' })
    const reassigned = await store.getApp(APP_ID)
    expect(reassigned).toMatchObject({ ownerOpenId: 'ou_owner_bea', ownerName: 'Bea Ruiz' })
    expect(reassigned?.ownerChatId).toBeUndefined()
  })
})
