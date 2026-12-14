// A long automation result goes to the connector whole: Feishu / Lark sends one card, or a summary card
// plus reply.md past the card limit, and Telegram uses its own chunks or reply.md document. Nothing is
// cut to fit — the same path `orca bot notify` and an explicit Feishu result take.
import { afterEach, describe, expect, it } from 'vitest'
import type { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { postToPreferredNotify } from './bot-notify'
import {
  APP_B,
  DM_BEA,
  TG_OWNER,
  createHarness,
  disposeHarnesses
} from './bot-preferred-notify-stage.test-fixture'
import { deliverRun } from './bot-preferred-notify-turns.test-fixture'

afterEach(disposeHarnesses)

describe('a result longer than a chat card', () => {
  const TAIL = 'END-OF-REPORT'
  /** A report of about `bytes`, whose last line proves whether the whole thing was delivered. */
  const report = (bytes: number): string => {
    const line = 'line of the nightly report\n'
    return `Nightly report\n${line.repeat(Math.ceil(bytes / line.length))}${TAIL}`
  }
  const cards = (server: FakeLarkServer) =>
    server.ops.filter((op) => op.kind === 'send' && op.msgType === 'interactive')

  it('sends a 12 KB Feishu result whole in one card, with no cut note', async () => {
    const { server, bot, delivery, credentialStore } = await createHarness()
    // B keeps its owner chat, so the card is a plain send to that DM.
    expect(await credentialStore.getApp(APP_B)).not.toBeNull()
    const text = report(12 * 1024)
    const { completion } = await deliverRun(bot, delivery, text)
    expect(completion.error).toBeUndefined()
    const sent = cards(server).filter((op) => op.targetId === DM_BEA)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.content).toContain(TAIL)
    expect(sent[0]!.content).not.toContain('cut short here')
    expect(server.uploads).toEqual([])
  })

  it('sends a 30 KB Feishu result as the usual summary card plus reply.md', async () => {
    const { server, bot, delivery } = await createHarness()
    const text = report(30 * 1024)
    const { completion } = await deliverRun(bot, delivery, text)
    expect(completion.error).toBeUndefined()
    const sent = cards(server).filter((op) => op.targetId === DM_BEA)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.content).toContain('reply.md')
    expect(sent[0]!.content).not.toContain('cut short here')
    expect(server.uploads.map((upload) => upload.fileName)).toEqual(['reply.md'])
    // The file carries the whole report, so the tail is in the DM's own upload rather than cut.
    expect(server.ops.some((op) => op.msgType === 'file' && op.targetId === DM_BEA)).toBe(true)
  })

  it('sends the same 30 KB through orca bot notify, on the same path', async () => {
    const { server, bot, delivery } = await createHarness()
    const text = report(30 * 1024)
    const posted = await postToPreferredNotify(delivery, { botId: bot.id, text }, () => [bot])
    expect(posted.ok).toBe(true)
    const sent = cards(server).filter((op) => op.targetId === DM_BEA)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.content).toContain('reply.md')
    expect(server.uploads.map((upload) => upload.fileName)).toEqual(['reply.md'])
  })

  it('keeps Telegram’s own limits: a 9.5 KB result takes its chunks, whole', async () => {
    const { bot, delivery, telegramService } = await createHarness({ telegramOwner: TG_OWNER })
    const text = report(9.5 * 1024)
    const { completion } = await deliverRun(bot, delivery, text)
    expect(completion.error).toBeUndefined()
    const sends = (telegramService?.recordedCalls ?? []).filter(
      (call) => call.method === 'sendMessage'
    )
    expect(sends.length).toBeGreaterThan(1)
    const joined = sends.map((call) => String(call.body.text)).join('')
    expect(joined).toContain(TAIL)
    expect(joined).not.toContain('cut short here')
    expect(
      (telegramService?.recordedCalls ?? []).some((call) => call.method === 'sendDocument')
    ).toBe(false)
  })

  it('keeps Telegram’s own document path for a 30 KB result', async () => {
    const { bot, delivery, telegramService } = await createHarness({ telegramOwner: TG_OWNER })
    const text = report(30 * 1024)
    const { completion } = await deliverRun(bot, delivery, text)
    expect(completion.error).toBeUndefined()
    const calls = telegramService?.recordedCalls ?? []
    expect(calls.some((call) => call.method === 'sendDocument')).toBe(true)
    // Its caption summarises; the whole answer is the attached file, and nothing is cut short.
    const caption = String(calls.find((call) => call.method === 'sendDocument')?.body.caption ?? '')
    expect(caption).not.toContain('cut short here')
  })
})
