// The Telegram owner-DM sender: one destination, the credential's paired owner, read again at the
// moment of sending. Every way it can refuse sends nothing — no group, no topic, no other person.
import { afterEach, describe, expect, it } from 'vitest'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import type { TelegramBotCredential } from './telegram-credential-store'
import { postTelegramOwnerDm, type TelegramOwnerDmDeps } from './telegram-owner-dm'
import { TelegramStateStore } from './telegram-state-store'

const TOKEN = ['500001001', `TEST_ONLY_${'c'.repeat(20)}`].join(':')
const BOT_ID = 'bot-scout'
const servers: FakeTelegramServer[] = []

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await server.close()
  }
})

const credential = (patch: Partial<TelegramBotCredential> = {}): TelegramBotCredential => ({
  telegramBotId: '500001001',
  botToken: TOKEN,
  botUsername: 'scout_notify_bot',
  botName: 'Scout',
  botId: BOT_ID,
  ownerUserId: '500001',
  ownerName: 'Maya Lin',
  updatedAt: '2026-12-14T00:00:00.000Z',
  ...patch
})

async function harness() {
  const server = new FakeTelegramServer()
  server.registerBot(TOKEN, {
    id: 500001001,
    is_bot: true,
    first_name: 'Scout',
    username: 'scout_notify_bot'
  })
  const baseUrl = await server.start()
  servers.push(server)
  const client = new TelegramBotApiClient({ token: TOKEN, apiBaseUrl: baseUrl })
  const deps = (patch: Partial<TelegramOwnerDmDeps> = {}): TelegramOwnerDmDeps => ({
    credential: credential(),
    client,
    stateStore: new TelegramStateStore(':memory:'),
    botName: 'Scout',
    ...patch
  })
  const sends = () => server.recordedCalls.filter((call) => call.method === 'sendMessage')
  return { server, deps, sends }
}

describe('posting to a Telegram bot’s paired owner', () => {
  it('sends one message to the owner’s own chat, and nothing else', async () => {
    const { deps, sends } = await harness()
    const result = await postTelegramOwnerDm(deps(), { botId: BOT_ID, text: 'Result: all green.' })
    expect(result).toEqual({ ok: true, chatId: 500001 })
    expect(sends()).toHaveLength(1)
    expect(Number(sends()[0]!.body.chat_id)).toBe(500001)
    expect(String(sends()[0]!.body.text)).toContain('Result: all green.')
    // No topic, no thread, no reply: a DM has none.
    expect(sends()[0]!.body.message_thread_id).toBeUndefined()
    expect(sends()[0]!.body.reply_parameters).toBeUndefined()
  })

  it('refuses when the credential belongs to another bot, which is not this destination', async () => {
    const { deps, sends } = await harness()
    const result = await postTelegramOwnerDm(
      deps({ credential: credential({ botId: 'bot-other' }) }),
      {
        botId: BOT_ID,
        text: 'Hi'
      }
    )
    expect(result).toEqual({ ok: false, refusal: 'target_gone' })
    expect(sends()).toEqual([])
  })

  it('refuses a bot it has no credential for', async () => {
    const { deps, sends } = await harness()
    const result = await postTelegramOwnerDm(deps({ credential: null }), {
      botId: BOT_ID,
      text: 'Hi'
    })
    expect(result).toEqual({ ok: false, refusal: 'target_gone' })
    expect(sends()).toEqual([])
  })

  it('refuses while the connector has no live client', async () => {
    const { deps, sends } = await harness()
    const result = await postTelegramOwnerDm(deps({ client: null }), { botId: BOT_ID, text: 'Hi' })
    expect(result).toEqual({ ok: false, refusal: 'connector_off' })
    expect(sends()).toEqual([])
  })

  it('refuses a bot whose owner was never paired or was cleared', async () => {
    const { deps, sends } = await harness()
    const result = await postTelegramOwnerDm(
      deps({ credential: credential({ ownerUserId: undefined }) }),
      { botId: BOT_ID, text: 'Hi' }
    )
    expect(result).toEqual({ ok: false, refusal: 'not_paired' })
    expect(sends()).toEqual([])
  })

  it('refuses an owner id that is not a usable chat id', async () => {
    const { deps, sends } = await harness()
    for (const ownerUserId of ['not-a-number', '0', '-42']) {
      const result = await postTelegramOwnerDm(deps({ credential: credential({ ownerUserId }) }), {
        botId: BOT_ID,
        text: 'Hi'
      })
      expect(result).toEqual({ ok: false, refusal: 'target_gone' })
    }
    expect(sends()).toEqual([])
  })

  it('refuses empty text', async () => {
    const { deps, sends } = await harness()
    const result = await postTelegramOwnerDm(deps(), { botId: BOT_ID, text: '   ' })
    expect(result).toEqual({ ok: false, refusal: 'empty_text' })
    expect(sends()).toEqual([])
  })

  it('reports a refused send without the token in its words', async () => {
    const { server, deps } = await harness()
    server.injectNextError(TOKEN, 'sendMessage', {
      status: 403,
      errorCode: 403,
      description: 'Forbidden: bot was blocked by the user'
    })
    const result = await postTelegramOwnerDm(deps(), { botId: BOT_ID, text: 'Result: all green.' })
    expect(result).toMatchObject({ ok: false, refusal: 'send_failed' })
    expect(result.ok === false && result.error).toContain('blocked')
    expect(result.ok === false && result.error).not.toContain(TOKEN)
  })
})
