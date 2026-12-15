// Posts the reply of a turn the owner's WeChat DM didn't ask for (a worker's report waking the chat,
// or words typed in Orca). The asked-for turn keeps draining through the reply outbox; this never
// doubles it. A bot's Chat is one chat whichever DM wrote to it last, so its link names the one
// conversation whose owner hears that chat's unasked turns: a link that says Feishu/Lark is theirs.
import { createHash } from 'node:crypto'
import { chatPaneKey } from '../../shared/agent-session/view/chat-pane-address'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import {
  WEIXIN_REPLY_CONTEXT_MISSING,
  WEIXIN_REPLY_CONTEXT_STALE
} from '../../shared/connector-bot-weixin-contract'
import type { ConversationTurnEnd } from '../external-conversations/slack-mirror-held'
import type { SlackMirrorTurn } from '../external-conversations/slack-mirror'
import {
  findLinkForSession,
  type ExternalConversationLinkStore
} from '../external-conversations/external-conversation-links'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { parseWeixinConversationExternalId } from './weixin-addressing'
import { WeixinApiError } from './weixin-api-types'
import type { WeixinAccountCredential } from './weixin-credential-store'
import type { WeixinProtocolClient } from './weixin-protocol-client'
import {
  WEIXIN_REPLY_CONTEXT_TTL_MS,
  weixinTextChunks,
  type WeixinReplyProblem
} from './weixin-reply-drain'
import type { WeixinStateStore } from './weixin-state-store'

export type WeixinMirrorDeps = {
  store: ExternalConversationLinkStore
  /** Tells the watching connector a turn's end; false while none watches. */
  emitTurnEnd: (event: ConversationTurnEnd) => boolean
}

/** Whether the conversation is a WeChat DM with the bot: the only place this connector ever replies.
 *  The router admits nothing else (no groups, no unconfirmed sender), so a WeChat link is a DM. */
function isWeixinDm(
  link: Pick<ExternalConversationLink, 'source' | 'externalId' | 'bot'>
): boolean {
  return (
    link.source === 'weixin' &&
    link.bot?.kind === 'bot-chat' &&
    parseWeixinConversationExternalId(link.externalId) !== null
  )
}

/** The WeChat half of the mirror seam: a turn the chat's bound DM didn't ask for releases its end so
 *  WeixinBridge posts the reply back into that DM. A `heard` turn answered a delivery, so the reply
 *  outbox owns it and nothing here may post it again. */
export class WeixinMirror {
  constructor(private readonly deps: WeixinMirrorDeps) {}

  /** The bound conversation's unasked turn, told so WeixinBridge posts its reply; null when the chat
   *  is linked to another connector (its own mirror owns it) or the turn was asked for. */
  turnEnded(sessionId: string, heard: boolean): SlackMirrorTurn | null {
    const linked = findLinkForSession(this.deps.store, sessionId)
    if (!linked || heard || !isWeixinDm(linked.link)) {
      return null
    }
    return {
      release: (event) => {
        this.deps.emitTurnEnd(event)
      }
    }
  }
}

/** A stable id per mirrored turn: a replayed end or a restarted host reuses it, and its claim keeps
 *  the reply from posting twice. The turn's start (`turnId`) names it; a turn that began before the
 *  watch (e.g. across a restart) has none, so its end clock stands in. */
export function weixinMirrorClaimKey(
  externalId: string,
  turnId: number | null,
  at: number
): string {
  return `${externalId}\u0000${turnId ?? `at:${at}`}`
}

/** The protocol's send id for one chunk of a mirrored reply: the same chunk of the same turn keeps
 *  its id across a retry, so a server that dedupes on it posts one bubble. */
export function weixinMirrorClientId(claimKey: string, chunk: number): string {
  const digest = createHash('sha256').update(claimKey).digest('hex').slice(0, 16)
  return `wxm-${digest}-${chunk}`
}

export type WeixinMirrorDeliveryDeps = {
  stateStore: WeixinStateStore
  seam: () => ExternalConversationSeam | null
  /** The account's stored credential: its confirmed owner is the only person this may post to. */
  getAccount: (ilinkBotId: string) => WeixinAccountCredential | null
  getClient: (ilinkBotId: string) => WeixinProtocolClient | null
  onProblem?: (ilinkBotId: string, problem: WeixinReplyProblem) => void
  onDelivered?: (ilinkBotId: string) => void
  now?: () => number
}

/** A mirrored turn's reply, posted into the owner DM with that conversation's newest context token.
 *  Any other event is a no-op. Best effort and at most once per turn: the claim is taken before the
 *  send and kept when a send fails, so an unknown outcome never becomes a second copy. */
export async function deliverWeixinMirrorTurn(
  deps: WeixinMirrorDeliveryDeps,
  event: ConversationTurnEnd
): Promise<void> {
  // `run-posts-feishu` means the run posts its own result elsewhere: no words to mirror here.
  if (event.mirror !== true) {
    return
  }
  const target = parseWeixinConversationExternalId(event.conversation.externalId)
  const text = event.lastAssistantMessage?.trim()
  if (!target || !text) {
    return
  }
  const { ilinkBotId, userId } = target
  const account = deps.getAccount(ilinkBotId)
  const client = deps.getClient(ilinkBotId)
  if (!account || !client) {
    return
  }
  // The owner the router already gates inbound messages on, read again at the moment of posting: a
  // conversation id that stopped being the confirmed owner's is never posted to.
  if (account.ownerUserId?.trim() !== userId) {
    console.warn('[weixin-bridge] mirrored turn refused: the DM is not the confirmed owner’s', {
      ilinkBotId
    })
    return
  }
  // The bot's Chat is one chat whichever DM wrote last: only the conversation its link names now may
  // receive this turn, and only the chat that ended it.
  const chat = deps.seam()?.linkedChat({
    source: 'weixin',
    externalId: event.conversation.externalId
  })
  if (
    !chat ||
    chat.worktreeId !== event.worktreeId ||
    chatPaneKey(chat.sessionId) !== event.paneKey
  ) {
    console.warn('[weixin-bridge] mirrored turn refused: the chat is bound elsewhere', {
      ilinkBotId
    })
    return
  }
  const now = deps.now?.() ?? Date.now()
  const claimKey = weixinMirrorClaimKey(event.conversation.externalId, event.turnId, event.at)
  if (!(await deps.stateStore.claimMirror(ilinkBotId, claimKey, now))) {
    return
  }
  // The conversation's newest inbound context: a mirrored reply answers nothing in particular, so it
  // takes the freshest one this account still holds for this chat, never another chat's or sign-in's.
  const binding = deps.stateStore.latestReplyBinding(ilinkBotId, event.conversation.externalId)
  if (!binding || binding.userId !== userId) {
    deps.onProblem?.(ilinkBotId, WEIXIN_REPLY_CONTEXT_MISSING)
    return
  }
  if (now - binding.boundAt > WEIXIN_REPLY_CONTEXT_TTL_MS) {
    deps.onProblem?.(ilinkBotId, WEIXIN_REPLY_CONTEXT_STALE)
    return
  }
  const chunks = weixinTextChunks(text)
  for (const [index, chunk] of chunks.entries()) {
    try {
      await client.sendTextMessage({
        toUserId: binding.userId,
        contextToken: binding.contextToken,
        text: chunk,
        clientId: weixinMirrorClientId(claimKey, index)
      })
    } catch (error) {
      if (error instanceof WeixinApiError && error.kind === 'unauthorized') {
        // The whole sign-in is refused: every context it held is spent.
        await deps.stateStore.dropBindingsForAccount(ilinkBotId).catch(() => undefined)
        deps.onProblem?.(ilinkBotId, WEIXIN_REPLY_CONTEXT_STALE)
        return
      }
      if (error instanceof WeixinApiError && error.kind === 'business') {
        // This conversation's context was refused; its newer one, once it has one, still stands.
        await deps.stateStore.dropBinding(ilinkBotId, binding.messageKey).catch(() => undefined)
        deps.onProblem?.(ilinkBotId, WEIXIN_REPLY_CONTEXT_STALE)
        return
      }
      // Network or timeout: no retry queue of its own, and the claim stays so a replay cannot double
      // a reply that may already be there.
      console.warn('[weixin-bridge] mirrored turn delivery failed', error)
      return
    }
  }
  deps.onDelivered?.(ilinkBotId)
}
