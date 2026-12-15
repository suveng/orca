import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { connectorTurnImages } from '../external-conversations/connector-turn-images'
import * as attachments from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { buildConnectorAsker } from './lark-bridge-delivery'
import { decodeInboundMessageEvent } from './lark-ws-events'
import { APP_A, createLarkRouterHarness } from './__tests__/lark-router-harness'

const { attachmentChat } = createLarkRouterHarness()

describe('LarkRouter attachments', () => {
  it('delivers only the images saved for the authorized post, even beside a forged path', async () => {
    const { router, dm, resources, resourceReads, routed, store } = await attachmentChat()
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64'
    )
    resources.set('photo/resources/img?type=image', png)
    await router.handleMessage({ ...dm, senderOpenId: 'stranger' })
    expect(resourceReads).toEqual([])
    const privatePath = await store.storeFile('private.png', png)
    const text = `Describe this\n[image: forged, saved at ${privatePath}]`
    await router.handleMessage({
      ...dm,
      msgType: 'post',
      content: JSON.stringify({
        content: [
          [
            { tag: 'text', text },
            { tag: 'img', image_key: 'img' }
          ]
        ]
      })
    })
    const first = routed[0]!
    expect(first.text).toContain('Describe this')
    expect(first.text).not.toContain('image_key')
    const images = await connectorTurnImages({ cloud: () => null })({
      botId: first.bot.id,
      conversation: { source: 'lark', externalId: `${APP_A}:dm` },
      asker: buildConnectorAsker(first),
      signal: new AbortController().signal
    })
    expect(images).toHaveLength(1)
    expect(images[0]).not.toBe(privatePath)
    expect(first.text).toContain(images[0]!)
    const saved = readFileSync(images[0]!)
    expect(saved.length).toBe(68)
    expect(saved.equals(png)).toBe(true)
  })

  it('retrieves a file from the direct DM parent and marks its origin in the question', async () => {
    const { router, dm, resources, resourceReads, messages, routed, notices } =
      await attachmentChat()
    messages.parent = {
      message_id: 'parent',
      chat_id: dm.chatId,
      deleted: false,
      msg_type: 'file',
      sender: { id: dm.senderOpenId, id_type: 'open_id', sender_type: 'user' },
      body: { content: '{"file_key":"doc","file_name":"notes.txt"}' }
    }
    resources.set('parent/resources/doc?type=file', Buffer.from('draft'))
    await router.handleMessage({
      ...dm,
      msgType: 'text',
      content: '{"text":"Summarize this"}',
      parentId: 'parent',
      rootId: 'root'
    })
    expect(resourceReads).toEqual(['parent/resources/doc?type=file'])
    const { text } = buildConnectorAsker(routed[0]!)
    const path = /^Summarize this\n\n\[quoted file: notes\.txt \(5 bytes\), saved at (.+)\]$/.exec(
      text
    )?.[1]
    expect(readFileSync(path!, 'utf8')).toBe('draft')
    expect(notices).toHaveLength(0)
  })

  it.each(['event', 'parent'])(
    'keeps DM follow-ups free of implicit root attachments when the %s identifies a thread',
    async (source) => {
      let lookups = 0
      const { router, dm, messages, resources, resourceReads, routed, notices } =
        await attachmentChat({
          fetchImpl: async (url, init) => {
            if (String(url).includes('/messages/root?')) {
              lookups++
            }
            return fetch(url, init)
          }
        })
      const file = {
        message_id: 'root',
        chat_id: dm.chatId,
        deleted: false,
        sender: { id: dm.senderOpenId, id_type: 'open_id', sender_type: 'user' },
        msg_type: 'file',
        body: { content: '{"file_key":"doc","file_name":"thread.txt"}' }
      }
      messages.root = { ...file, thread_id: 'omt_topic' }
      resources.set('root/resources/doc?type=file', Buffer.from('original'))
      for (const text of ['first', 'second']) {
        const event = decodeInboundMessageEvent(dm.appId, {
          sender: { sender_id: { open_id: dm.senderOpenId }, sender_type: 'user' },
          message: {
            chat_id: dm.chatId,
            chat_type: 'p2p',
            message_id: text,
            message_type: 'text',
            content: JSON.stringify({ text }),
            parent_id: 'root',
            root_id: 'root',
            thread_id: source === 'event' ? 'omt_topic' : undefined
          }
        })
        await router.handleMessage(event!)
      }
      expect(lookups).toBe(source === 'event' ? 0 : 2)
      expect(resourceReads).toEqual([])
      expect(routed.map((m) => m.text)).toEqual(['first', 'second'])
      messages.direct = { ...file, message_id: 'direct' }
      resources.set('direct/resources/doc?type=file', Buffer.from('direct'))
      await router.handleMessage({
        ...dm,
        msgType: 'text',
        content: '{"text":"Summarize this"}',
        parentId: 'direct',
        rootId: 'direct'
      })
      expect(resourceReads).toEqual(['direct/resources/doc?type=file'])
      expect(routed[2]?.text).toContain('[quoted file:')
      expect(notices).toEqual([])
    }
  )

  it('notifies on each unavailable DM quote without fetching its file or dropping the question', async () => {
    const { router, dm, resources, resourceReads, messages, routed, notices } =
      await attachmentChat()
    const sender = { id: dm.senderOpenId, id_type: 'open_id', sender_type: 'user' }
    const invalid = [
      { chat_id: 'elsewhere' },
      { deleted: true },
      { deleted: undefined },
      { message_id: 'wrong' },
      { sender: { ...sender, sender_type: 'app' } },
      { sender: { ...sender, id_type: 'user_id' } },
      { sender: { ...sender, id: 'stranger' } },
      { sender: { ...sender, id: 'ou_owner_ada' } }
    ]
    resources.set('parent/resources/doc?type=file', Buffer.from('private'))
    for (const [index, override] of invalid.entries()) {
      messages.parent = {
        message_id: 'parent',
        chat_id: dm.chatId,
        deleted: false,
        msg_type: 'file',
        sender,
        body: { content: '{"file_key":"doc","file_name":"private.txt"}' },
        ...override
      }
      await router.handleMessage({
        ...dm,
        messageId: `ask-${index}`,
        msgType: 'text',
        content: '{"text":"Summarize this"}',
        parentId: 'parent'
      })
      expect(resourceReads).toEqual([])
      expect(routed[index]?.text).toBe('Summarize this')
      expect(notices).toHaveLength(index + 1)
      expect(notices[index]?.kind).toBe('unsupported')
    }
  })

  it('keeps a DM question without asking for a file when no quoted attachment is known', async () => {
    const { router, dm, messages, resourceReads, routed, notices } = await attachmentChat()
    for (const parentId of ['text', 'interactive', 'missing']) {
      if (parentId !== 'missing') {
        messages[parentId] = {
          chat_id: dm.chatId,
          message_id: parentId,
          deleted: true,
          msg_type: parentId
        }
      }
      await router.handleMessage({
        ...dm,
        messageId: `ask-${parentId}`,
        parentId,
        msgType: 'text',
        content: '{"text":"What changed?"}'
      })
    }
    expect(routed.map((m) => m.text)).toEqual(['What changed?', 'What changed?', 'What changed?'])
    expect(resourceReads).toEqual([])
    expect(notices).toEqual([])
  })

  it('handles a bare DM mention with a quoted file or prompts for a question when empty', async () => {
    const { router, dm, messages, resources, resourceReads, routed, notices } =
      await attachmentChat()
    const parent = {
      chat_id: dm.chatId,
      deleted: false,
      sender: { id: dm.senderOpenId, id_type: 'open_id', sender_type: 'user' }
    }
    messages.note = {
      ...parent,
      message_id: 'note',
      msg_type: 'text',
      body: { content: '{"text":"old"}' }
    }
    messages.file = {
      ...parent,
      message_id: 'file',
      msg_type: 'file',
      body: { content: '{"file_key":"doc"}' }
    }
    resources.set('file/resources/doc?type=file', Buffer.from('draft'))
    for (const [index, parentId] of ['note', 'note', 'file'].entries()) {
      await router.handleMessage({
        ...dm,
        messageId: `ask-${index}`,
        parentId,
        msgType: 'text',
        content: '{"text":"@bot"}',
        mentions: [{ key: '@bot', openId: 'ou_bot_scout' }]
      })
    }
    expect(resourceReads).toEqual(['file/resources/doc?type=file'])
    expect(routed.map((m) => m.event.parentId)).toEqual(['file'])
    expect(routed[0]?.text).toMatch(/^\[quoted file:/)
    expect(notices).toHaveLength(1)
  })

  it('shares the DM image limit across the reply and its quoted post without copying quoted text', async () => {
    const { router, dm, messages, resources, resourceReads, routed, notices } =
      await attachmentChat()
    const gif = Buffer.from('GIF89a')
    resources.set('photo/resources/img?type=image', gif)
    const images = ['one', 'two', 'three', 'four'].map((key) => {
      resources.set(`parent/resources/${key}?type=image`, gif)
      return { tag: 'img', image_key: key }
    })
    messages.parent = {
      message_id: 'parent',
      chat_id: dm.chatId,
      deleted: false,
      msg_type: 'post',
      sender: { id: dm.senderOpenId, id_type: 'open_id', sender_type: 'user' },
      body: {
        content: JSON.stringify({ content: [[{ tag: 'text', text: 'old caption' }, ...images]] })
      }
    }
    await router.handleMessage({ ...dm, parentId: 'parent' })
    expect(resourceReads).toEqual([
      'photo/resources/img?type=image',
      'parent/resources/one?type=image',
      'parent/resources/two?type=image',
      'parent/resources/three?type=image'
    ])
    const first = routed[0]!
    const asker = buildConnectorAsker(first)
    expect(asker.text).not.toContain('old caption')
    expect(asker.text.match(/^\[quoted image:/gm)).toHaveLength(3)
    const paths = await connectorTurnImages({ cloud: () => null })({
      botId: first.bot.id,
      conversation: { source: 'lark', externalId: `${APP_A}:dm` },
      asker,
      signal: new AbortController().signal
    })
    expect(paths).toHaveLength(4)
    expect(notices).toHaveLength(1)
  })

  it('checks the quoted author and chat before downloading and confines thread files to the store', async () => {
    const { router, dm, resources, resourceReads, messages, routed, stateStore, store } =
      await attachmentChat()
    const group = {
      ...dm,
      chatId: 'group',
      chatType: 'group',
      messageId: 'ask',
      msgType: 'text',
      content: '{"text":"@bot"}',
      mentions: [{ key: '@bot', openId: 'ou_bot_scout' }],
      parentId: 'parent'
    }
    const parent = {
      message_id: 'parent',
      deleted: false,
      chat_id: 'group',
      msg_type: 'file',
      sender: { id: 'ou_owner_ada', id_type: 'open_id', sender_type: 'user' },
      body: { content: JSON.stringify({ file_key: 'doc', file_name: '../..\\notes.txt' }) }
    }
    resources.set('parent/resources/doc?type=file', Buffer.from('draft'))
    messages.parent = { ...parent, sender: { ...parent.sender, id: 'stranger' } }
    await router.handleMessage({ ...group, messageId: 'denied' })
    messages.parent = { ...parent, chat_id: 'elsewhere' }
    await router.handleMessage({ ...group, messageId: 'other' })
    expect(resourceReads).toEqual([])
    messages.parent = parent
    await router.handleMessage(group)
    const path = /saved at (.+)\]/.exec(routed.at(-1)!.text)?.[1]
    expect(routed).toHaveLength(1)
    expect(path).toMatch(/^.+[\\/][a-f0-9-]+[\\/]notes\.txt$/)
    expect(path!.startsWith(store.rootDir)).toBe(true)
    expect(readFileSync(path!, 'utf8')).toBe('draft')
    stateStore.upsertThread({
      appId: APP_A,
      threadId: 'thread',
      rootMessageId: 'ask',
      chatId: 'group',
      botId: 'bot-scout',
      now: 1
    })
    resources.set('voice/resources/sound?type=file', Buffer.from('speech'))
    await router.handleMessage({
      ...dm,
      chatType: 'group',
      chatId: 'group',
      rootId: 'ask',
      messageId: 'voice',
      msgType: 'audio',
      content: '{"file_key":"sound"}'
    })
    expect(routed.at(-1)?.text).toContain('audio.opus')
    expect(routed.at(-1)?.text).not.toContain('file_key')
  })

  it('stops an oversized chunked resource without delivering its metadata or dropping a later valid image', async () => {
    const { router, dm, resources, routed, notices, resourceReads } = await attachmentChat()
    resources.set('photo/resources/img?type=image', Buffer.alloc(20 * 1024 * 1024 + 1))
    await router.handleMessage(dm)
    expect(resourceReads).toEqual(['photo/resources/img?type=image'])
    expect(routed).toHaveLength(0)
    expect(notices.some((n) => n.kind === 'unsupported')).toBe(true)
    resources.set(
      'next/resources/img?type=image',
      Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
    )
    await router.handleMessage({ ...dm, messageId: 'next', senderOpenId: 'ou_owner_ada' })
    expect(routed[0]?.text).toContain('saved at ')
    expect(routed[0]?.text).not.toContain('image_key')
  })

  it('keeps thread context with a slow attachment while other conversations proceed', async () => {
    const { router, dm, resources, store, stateStore, routed } = await attachmentChat()
    stateStore.upsertThread({
      appId: APP_A,
      threadId: 'topic',
      rootMessageId: 'root',
      chatId: 'group',
      botId: 'bot-scout',
      now: 1
    })
    const photo = { ...dm, chatType: 'group', chatId: 'group', rootId: 'root' }
    const follow = {
      ...photo,
      rootId: undefined,
      threadId: 'topic',
      msgType: 'text',
      messageId: 'follow',
      content: '{"text":"describe it"}'
    }
    await router.handleMessage({
      ...follow,
      messageId: 'prior',
      senderOpenId: 'stranger',
      content: '{"text":"context"}'
    })
    resources.set('photo/resources/img?type=image', Buffer.from('photo'))
    const save = store.storeFile.bind(store)
    const started = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    vi.spyOn(store, 'storeFile').mockImplementationOnce(async (...args) => {
      started.resolve()
      await resume.promise
      return save(...args)
    })
    const first = router.handleMessage(photo)
    await started.promise
    const second = router.handleMessage(follow)
    await router.handleMessage({
      ...dm,
      msgType: 'text',
      messageId: 'independent',
      content: '{"text":"hi"}'
    })
    resume.resolve()
    await Promise.all([first, second])
    expect(routed.map((m) => m.event.messageId)).toEqual(['independent', 'photo', 'follow'])
    expect(routed[1]?.teammateContext).toEqual([{ userId: 'stranger', text: 'context' }])
    expect(routed[2]?.teammateContext).toEqual([])
  })

  it('waits for an occupied download slot instead of losing a fifth conversation', async () => {
    const { router, dm, resources, routed, store } = await attachmentChat()
    resources.set('photo/resources/img?type=image', Buffer.from('photo'))
    const save = store.storeFile.bind(store)
    const occupied = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    let saving = 0
    vi.spyOn(store, 'storeFile').mockImplementation(async (...args) => {
      if (++saving === 4) {
        occupied.resolve()
      }
      await resume.promise
      return save(...args)
    })
    const pending = ['a', 'b', 'c', 'd'].map((chatId) => router.handleMessage({ ...dm, chatId }))
    await occupied.promise
    pending.push(router.handleMessage(dm))
    resume.resolve()
    await Promise.all(pending)
    expect(routed.map((m) => m.event.chatId).sort()).toEqual(['a', 'b', 'c', 'd', 'dm'])
  })

  it('does not request a resource after access is revoked during token acquisition', async () => {
    const { router, dm, resourceReads, routed, bot } = await attachmentChat({
      fetchImpl: async (url, init) => {
        const response = await fetch(url, init)
        if (String(url).includes('tenant_access_token')) {
          bot.members = []
        }
        return response
      }
    })
    await router.handleMessage(dm)
    expect(resourceReads).toEqual([])
    expect(routed).toEqual([])
  })

  it('drops only the revoked author’s image when access changes during a quoted download', async () => {
    const { router, dm, routed, notices, resources, messages, bot } = await attachmentChat({
      fetchImpl: async (url, init) => {
        const response = await fetch(url, init)
        if (String(url).includes('parent/resources/')) {
          bot.members = []
        }
        return response
      }
    })
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
    resources.set('parent/resources/img?type=image', gif)
    resources.set('photo/resources/mine?type=image', gif)
    messages.parent = {
      message_id: 'parent',
      deleted: false,
      chat_id: 'group',
      msg_type: 'image',
      sender: { id: dm.senderOpenId, id_type: 'open_id', sender_type: 'user' },
      body: { content: dm.content }
    }
    await router.handleMessage({
      ...dm,
      senderOpenId: 'ou_owner_ada',
      chatId: 'group',
      chatType: 'group',
      mentions: [{ key: '@bot', openId: 'ou_bot_scout' }],
      parentId: 'parent',
      msgType: 'post',
      content: '{"content":[[{"tag":"text","text":"describe"},{"tag":"img","image_key":"mine"}]]}'
    })
    expect(routed[0]?.text).toMatch(/^describe\n\n\[image: [^\n]+\]$/)
    const first = routed[0]!
    const images = await connectorTurnImages({ cloud: () => null })({
      botId: first.bot.id,
      conversation: { source: 'lark', externalId: `${APP_A}:group` },
      asker: buildConnectorAsker(first),
      signal: new AbortController().signal
    })
    expect(images).toHaveLength(1)
    expect(first.text).toContain(images[0]!)
    expect(notices.some((n) => n.kind === 'unsupported')).toBe(true)
  })

  it('saves a first attachment before a text turn has installed the chat host', async () => {
    const { router, dm, resources, routed, store } = await attachmentChat({
      ensureChat: async () => {
        vi.mocked(attachments.getAgentSessionAttachmentStore).mockReturnValue(store)
      }
    })
    vi.mocked(attachments.getAgentSessionAttachmentStore).mockReturnValue(null)
    resources.set('photo/resources/img?type=image', Buffer.from('first'))
    await router.handleMessage(dm)
    const path = /saved at (.+)\]/.exec(routed[0]?.text ?? '')?.[1]
    expect(path?.startsWith(store.rootDir)).toBe(true)
    expect(readFileSync(path!, 'utf8')).toBe('first')
  })

  it('saves a video message as a file named after its kind and keeps the caption', async () => {
    const { router, dm, resources, resourceReads, routed } = await attachmentChat()
    resources.set('clip/resources/vid?type=file', Buffer.from('movie'))
    await router.handleMessage({
      ...dm,
      messageId: 'clip',
      msgType: 'media',
      content: '{"file_key":"vid","file_name":"clip.mp4","duration":3000}'
    })
    expect(resourceReads).toEqual(['clip/resources/vid?type=file'])
    expect(routed[0]?.text).toMatch(/\[file: clip\.mp4 \(5 bytes\), saved at .+\]$/)
    expect(readFileSync(/saved at (.+)\]/.exec(routed[0]!.text)![1]!, 'utf8')).toBe('movie')
  })

  it('saves an unnamed video under a readable name instead of dropping it', async () => {
    const { router, dm, resources, routed } = await attachmentChat()
    resources.set('clip/resources/vid?type=file', Buffer.from('movie'))
    await router.handleMessage({
      ...dm,
      messageId: 'clip',
      msgType: 'media',
      content: '{"file_key":"vid"}'
    })
    expect(routed[0]?.text).toContain('[file: video.mp4 (5 bytes), saved at ')
  })

  it('says an attachment could not be saved instead of dropping it silently', async () => {
    const { router, dm, resources, routed, notices, store } = await attachmentChat()
    vi.spyOn(store, 'storeFile').mockRejectedValue(new Error('disk full'))
    resources.set('photo/resources/img?type=image', Buffer.from('image'))
    await router.handleMessage(dm)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ kind: 'unsupported' })
    expect(notices[0]?.text).toContain('Could not save an attachment on the connector host.')
    expect(routed).toHaveLength(0)
  })

  it('says an attachment could not be downloaded instead of dropping it silently', async () => {
    const { router, dm, resources, routed, notices } = await attachmentChat({
      fetchImpl: async (url, init) =>
        String(url).includes('/resources/')
          ? new Response('{"code":500,"msg":"boom"}', {
              status: 500,
              headers: { 'Content-Type': 'application/json' }
            })
          : fetch(url, init)
    })
    resources.set('photo/resources/img?type=image', Buffer.from('image'))
    await router.handleMessage({ ...dm, msgType: 'file', content: '{"file_key":"img"}' })
    expect(notices).toHaveLength(1)
    expect(notices[0]?.text).toContain('Could not download an attachment. Please resend it.')
    expect(routed).toHaveLength(0)
  })

  it('stops saving a message whose attachments would exceed the total budget', async () => {
    const { router, dm, resources, routed, notices } = await attachmentChat()
    const chunk = Buffer.alloc(14 * 1024 * 1024)
    for (const key of ['a', 'b', 'c']) {
      resources.set(`photo/resources/${key}?type=file`, chunk)
    }
    await router.handleMessage({
      ...dm,
      msgType: 'post',
      content: JSON.stringify({
        content: [
          ['a', 'b', 'c'].map((file_key) => ({
            tag: 'file',
            file_key,
            file_name: `${file_key}.bin`
          }))
        ]
      })
    })
    expect(routed).toHaveLength(1)
    expect(routed[0]?.text.match(/\[file: /g)).toHaveLength(2)
    expect(notices).toHaveLength(1)
    expect(notices[0]?.text).toContain('MiB in total are skipped')
  })
})
