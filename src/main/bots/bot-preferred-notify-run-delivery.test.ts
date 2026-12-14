// One automation result, one chat: a run whose results go to the bot's preferred notification target
// must reach that target once and leave nothing in the conversation it ran in — not when that
// conversation is another app's owner DM, not when its DM still holds a reply that never ended, not
// when that DM has been rebound, and not when another reply is waiting behind it. The real turn end,
// the real LarkBridge over a fake Feishu service, and the real senders are used, so this is the
// production path minus Electron.
import { afterEach, describe, expect, it } from 'vitest'
import { larkConversationExternalId } from '../lark/lark-message-text'
import {
  APP_A,
  APP_B,
  DM_ADA,
  DM_BEA,
  ORDINARY_TEXT,
  RUN_TEXT,
  TG_OWNER,
  createHarness,
  disposeHarnesses,
  openOwnerDm
} from './bot-preferred-notify-stage.test-fixture'
import {
  deliverRun,
  directTurnEnd,
  mirroredTurnEnd,
  openerWith,
  textOps,
  waitFor
} from './bot-preferred-notify-turns.test-fixture'

afterEach(disposeHarnesses)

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
    // The run's own chat held this DM; another chat took it over before the run's end arrived, so
    // the seam's link now names that other chat — a real rebind, as routing writes it.
    fakeSeam.linkOwnerDm(
      larkConversationExternalId(APP_A, DM_ADA),
      'session-run',
      'chat:session-run'
    )
    fakeSeam.linkOwnerDm(
      larkConversationExternalId(APP_A, DM_ADA),
      'session-other',
      'chat:session-other'
    )
    mirroredTurnEnd(
      larkConversationExternalId(APP_A, DM_ADA),
      'session-run',
      { opener: openerWith('preferred'), lastAssistantMessage: RUN_TEXT },
      fakeSeam.emit
    )
    const { completion } = await deliverRun(bot, delivery)
    expect(completion.error).toBeUndefined()
    await waitFor(() => expect(server.ops.filter((op) => op.targetId === DM_BEA)).toHaveLength(1))
    expect(textOps(server, RUN_TEXT).map((op) => op.targetId)).toEqual([DM_BEA])
  })

  it('leaves the next reply’s turn and its status card alone when its own end arrives late', async () => {
    const { server, bot, delivery, fakeSeam } = await createHarness()
    // Ada's next question is the turn waiting in the DM: its slot and status card are open when the
    // run's end arrives late (the run read its journal and workers before emitting).
    await openOwnerDm(server, APP_A, DM_ADA, 'and the tests?')
    await waitFor(() =>
      expect(fakeSeam.starts.some((s) => s.prompt === 'and the tests?')).toBe(true)
    )
    const waitingCard = () =>
      server.ops.find(
        (op) => op.kind === 'send' && op.targetId === DM_ADA && op.content?.includes('Thinking')
      )
    await waitFor(() => expect(waitingCard()).toBeDefined())

    mirroredTurnEnd(
      larkConversationExternalId(APP_A, DM_ADA),
      'session-run',
      { opener: openerWith('preferred'), lastAssistantMessage: RUN_TEXT },
      fakeSeam.emit
    )
    const { completion } = await deliverRun(bot, delivery)
    expect(completion.error).toBeUndefined()
    // The run's end is not that turn's answer: its status card is still the waiting turn's.
    expect(
      server.ops.some((op) => op.kind === 'delete' && op.messageId === waitingCard()!.messageId)
    ).toBe(false)

    // That turn's own answer (the bridge's direct fallback needs its slot) still arrives.
    directTurnEnd(
      larkConversationExternalId(APP_A, DM_ADA),
      'session-question',
      ORDINARY_TEXT,
      fakeSeam.emit
    )
    await waitFor(() =>
      expect(server.ops.some((op) => op.content?.includes(ORDINARY_TEXT))).toBe(true)
    )
    // B got its notification, A only its own waiting answer, and the result text never reached A.
    expect(textOps(server, RUN_TEXT).map((op) => op.targetId)).toEqual([DM_BEA])
    expect(textOps(server, ORDINARY_TEXT).map((op) => op.targetId)).toEqual([DM_ADA])
    expect(server.uploads).toEqual([])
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
