import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../bots/bot.test-fixture'
import { DEFAULT_PAIRING_CODE_TTL_MS, larkConversationExternalId, LarkRouter } from './lark-router'
import { LarkStateStore } from './lark-state-store'
import { APP_A, APP_B, createLarkRouterHarness, makeApp } from './__tests__/lark-router-harness'

const harness = createLarkRouterHarness()
const { setup } = harness

afterEach(() => {
  vi.restoreAllMocks()
  harness.closeAll()
})

describe('LarkRouter', () => {
  it('scopes invited members strictly to their workspaceId appId (app-A member rejected on app-B)', async () => {
    const { router, routed, notices } = setup([
      makeApp({ appId: APP_A, botOpenId: 'ou_bot_a' }),
      makeApp({ appId: APP_B, botOpenId: 'ou_bot_b' })
    ])

    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_a',
      chatId: 'oc_dm_a',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'allowed on A' }),
      senderOpenId: 'ou_member_sam',
      senderType: 'user',
      mentions: []
    })
    await router.handleMessage({
      appId: APP_B,
      messageId: 'om_b',
      chatId: 'oc_dm_b',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'blocked on B' }),
      senderOpenId: 'ou_member_sam',
      senderType: 'user',
      mentions: []
    })

    expect(routed).toHaveLength(1)
    expect(routed[0]?.app.appId).toBe(APP_A)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ appId: APP_B, sender: 'ou_member_sam' })
  })

  it('ignores unmentioned top-level group messages even from the owner', async () => {
    const { router, routed } = setup([makeApp({ appId: APP_A })])

    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_top_chatter',
      chatId: 'oc_grp',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: 'lunch at noon?' }),
      senderOpenId: 'ou_owner_ada',
      senderType: 'user',
      mentions: []
    })

    expect(routed).toHaveLength(0)
  })

  it('routes only @-mentions in mention-only mode, and unmentioned thread replies once group read is on', async () => {
    const reply = {
      appId: APP_A,
      messageId: 'om_thread_reply',
      chatId: 'oc_grp',
      chatType: 'group',
      threadId: 'omt_om_root',
      rootId: 'om_root',
      msgType: 'text',
      content: JSON.stringify({ text: 'and the second one?' }),
      senderOpenId: 'ou_owner_ada',
      senderType: 'user',
      mentions: []
    }
    const openThread = (store: LarkStateStore) =>
      store.upsertThread({
        appId: APP_A,
        threadId: 'omt_om_root',
        rootMessageId: 'om_root',
        chatId: 'oc_grp',
        botId: 'bot-scout'
      })

    const mentionOnly = setup([makeApp({ appId: APP_A, groupMode: 'mention_only' })])
    openThread(mentionOnly.stateStore)
    await mentionOnly.router.handleMessage(reply)
    expect(mentionOnly.routed).toHaveLength(0)
    expect(mentionOnly.notices).toHaveLength(0)

    // An @mention in the same thread still continues that thread.
    await mentionOnly.router.handleMessage({
      ...reply,
      messageId: 'om_thread_mention',
      mentions: [{ key: '@_user_1', openId: 'ou_bot_scout' }]
    })
    expect(mentionOnly.routed).toHaveLength(1)
    expect(mentionOnly.routed[0]?.existingThreadId).toBe('omt_om_root')

    // Someone else's @ is not this bot's request, even inside its own thread.
    await mentionOnly.router.handleMessage({
      ...reply,
      messageId: 'om_thread_mention_teammate',
      mentions: [{ key: '@_user_2', openId: 'ou_member_sam' }]
    })
    expect(mentionOnly.routed).toHaveLength(1)

    const groupRead = setup([makeApp({ appId: APP_A, groupMode: 'all_group_messages' })])
    openThread(groupRead.stateStore)
    await groupRead.router.handleMessage(reply)
    expect(groupRead.routed).toHaveLength(1)
    expect(groupRead.routed[0]?.existingThreadId).toBe('omt_om_root')

    // An unresolved bot id cannot confirm who was @-ed, so mention-only drops the message (an @ of
    // someone else must never become a request); the host resolves the id before routing.
    const unresolved = setup([
      makeApp({ appId: APP_A, groupMode: 'mention_only', botOpenId: undefined })
    ])
    openThread(unresolved.stateStore)
    await unresolved.router.handleMessage(reply)
    await unresolved.router.handleMessage({
      ...reply,
      messageId: 'om_thread_mention_unresolved',
      mentions: [{ key: '@_user_1', openId: 'ou_bot_scout' }]
    })
    await unresolved.router.handleMessage({
      ...reply,
      messageId: 'om_thread_mention_teammate_unresolved',
      mentions: [{ key: '@_user_2', openId: 'ou_member_sam' }]
    })
    expect(unresolved.routed).toHaveLength(0)
    expect(unresolved.notices).toHaveLength(0)
  })

  it('caps owner pairing attempts (5 per sender, 10 per code) and refuses to replace an existing owner', async () => {
    // 1) Existing owner cannot be replaced through pairing.
    const withOwner = setup([makeApp({ appId: APP_A, ownerOpenId: 'ou_owner_ada' })])
    withOwner.router.setPairingCode(APP_A, '123456')
    await withOwner.router.handleMessage({
      appId: APP_A,
      messageId: 'om_hijack',
      chatId: 'oc_dm',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'pair 123456' }),
      senderOpenId: 'ou_attacker',
      senderType: 'user',
      mentions: []
    })
    expect(withOwner.paired).toHaveLength(0)

    // 2) Per-sender cap: 5 wrong guesses lock out that sender even when they later send the right code.
    const perSender = setup([makeApp({ appId: APP_A, ownerOpenId: undefined })])
    perSender.router.setPairingCode(APP_A, '654321')
    for (let i = 0; i < 5; i += 1) {
      await perSender.router.handleMessage({
        appId: APP_A,
        messageId: `om_wrong_${i}`,
        chatId: 'oc_dm',
        chatType: 'p2p',
        msgType: 'text',
        content: JSON.stringify({ text: `pair 00000${i}` }),
        senderOpenId: 'ou_guesser',
        senderType: 'user',
        mentions: []
      })
    }
    await perSender.router.handleMessage({
      appId: APP_A,
      messageId: 'om_right_too_late',
      chatId: 'oc_dm',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'pair 654321' }),
      senderOpenId: 'ou_guesser',
      senderType: 'user',
      mentions: []
    })
    expect(perSender.paired).toHaveLength(0)

    // 3) Per-code cap: 10 wrong guesses across multiple senders void the code for everyone.
    const perCode = setup([makeApp({ appId: APP_A, ownerOpenId: undefined })])
    perCode.router.setPairingCode(APP_A, '987654')
    for (let i = 0; i < 10; i += 1) {
      await perCode.router.handleMessage({
        appId: APP_A,
        messageId: `om_multi_${i}`,
        chatId: 'oc_dm',
        chatType: 'p2p',
        msgType: 'text',
        content: JSON.stringify({ text: 'pair 111111' }),
        senderOpenId: `ou_guesser_${Math.floor(i / 4)}`,
        senderType: 'user',
        mentions: []
      })
    }
    await perCode.router.handleMessage({
      appId: APP_A,
      messageId: 'om_real_owner',
      chatId: 'oc_dm',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'pair 987654' }),
      senderOpenId: 'ou_real_owner',
      senderType: 'user',
      mentions: []
    })
    expect(perCode.paired).toHaveLength(0)

    // 4) Valid pairing succeeds when no owner is set and within limits.
    const valid = setup([makeApp({ appId: APP_A, ownerOpenId: undefined })])
    valid.router.setPairingCode(APP_A, '445566')
    await valid.router.handleMessage({
      appId: APP_A,
      messageId: 'om_ok',
      chatId: 'oc_dm',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'pair 445566' }),
      senderOpenId: 'ou_owner_ada',
      senderType: 'user',
      mentions: []
    })
    expect(valid.paired).toEqual([{ appId: APP_A, ownerOpenId: 'ou_owner_ada' }])

    // 5) Only the shown `pair <code>` command pairs: a bare code is an ordinary message.
    const bare = setup([makeApp({ appId: APP_A, ownerOpenId: undefined })])
    bare.router.setPairingCode(APP_A, '778899')
    await bare.router.handleMessage({
      appId: APP_A,
      messageId: 'om_ok_bare',
      chatId: 'oc_dm',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: '778899' }),
      senderOpenId: 'ou_owner_maya',
      senderType: 'user',
      mentions: []
    })
    expect(bare.paired).toEqual([])
    expect(bare.router.getActivePairingCode(APP_A)).toBe('778899')

    // 6) Active pairing code stays valid up to DEFAULT_PAIRING_CODE_TTL_MS (1h) and expires past it.
    let clock = 1_700_000_000_000
    const expiring = new LarkRouter({
      stateStore: new LarkStateStore(':memory:'),
      getClient: () => null,
      getApp: () => makeApp({ appId: APP_A, ownerOpenId: undefined }),
      getBot: () => makeTestBot({ id: 'bot-scout', name: 'Scout' }),
      onAuthorizedMessage: async () => undefined,
      sendNotice: async () => undefined,
      now: () => clock
    })
    expiring.setPairingCode(APP_A, '112233')
    clock += DEFAULT_PAIRING_CODE_TTL_MS - 1_000
    expect(expiring.getActivePairingCode(APP_A)).toBe('112233')
    clock += 2_000
    expect(expiring.getActivePairingCode(APP_A)).toBeUndefined()
  })

  it('rejects Stop card clicks whose externalId belongs to a different app', async () => {
    const { router, stops } = setup([makeApp({ appId: APP_A }), makeApp({ appId: APP_B })])
    const crossApp = await router.handleCardAction({
      appId: APP_B,
      operatorOpenId: 'ou_owner_ada',
      openMessageId: 'om_status',
      openChatId: 'oc_1',
      actionValue: { action: 'stop', externalId: larkConversationExternalId(APP_A, 'oc_1') }
    })
    expect(crossApp).toEqual({
      toast: { type: 'warning', content: 'This stop button does not belong to this bot.' }
    })
    expect(stops).toHaveLength(0)

    const sameApp = await router.handleCardAction({
      appId: APP_A,
      operatorOpenId: 'ou_owner_ada',
      openMessageId: 'om_status',
      openChatId: 'oc_1',
      actionValue: { action: 'stop', externalId: larkConversationExternalId(APP_A, 'oc_1') }
    })
    expect(sameApp).toEqual({ toast: { type: 'info', content: 'Stopping…' } })
    expect(stops).toEqual([{ appId: APP_A, externalId: larkConversationExternalId(APP_A, 'oc_1') }])
    vi.restoreAllMocks()
  })
})
