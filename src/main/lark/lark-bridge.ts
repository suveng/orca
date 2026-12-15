// Bridges LarkRouter events to ExternalConversationSeam and delegates reply outbox draining.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import {
  buildConnectorAsker,
  deliverLarkAnswer,
  notifyLarkDispatchFailed,
  openLarkGroupThread,
  type ActiveLarkTurnUi
} from './lark-bridge-delivery'
import { answerLarkPrompt, cancelLarkConversation } from './lark-bridge-actions'
import { postLarkPromptCard } from './lark-prompt-delivery'
import { buildStatusCard } from './lark-cards'
import { larkConversationExternalId, parseLarkConversationExternalId } from './lark-message-text'
import { LarkReplyDrainer, larkReplyAccount } from './lark-reply-drainer'
import { deliverLarkMirrorTurn } from './lark-mirror'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkPendingPrompt, LarkRoutedMessage, LarkRouter } from './lark-router'
import type { LarkStateStore } from './lark-state-store'
import {
  activateTurnStatusCard,
  deletePendingStatusCard,
  recallAnsweredTurnCards,
  releaseTurnSlot,
  sweepOrphanLarkStatusCards
} from './lark-status-cards'

export { larkReplyAccount } from './lark-reply-drainer'

const DEFAULT_PATCH_THROTTLE_MS = 3_000
const ACK_REACTION_EMOJI = 'OnIt'

export type LarkBridgeDeps = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  listConnectedAppIds: () => string[]
  getBotNameForApp: (appId: string) => string
  /** The credential's trusted owner open_id; null while the app has no paired owner. */
  getOwnerOpenId: (appId: string) => string | null
  resolveActorName?: (appId: string, openId: string) => string
  getRouter: () => LarkRouter
  replyJournal?: () => ConnectorReplyJournal | null
  now?: () => number
  patchThrottleMs?: number
  outboxRetryBaseMs?: number
}

export class LarkBridge {
  private readonly deps: LarkBridgeDeps
  private readonly now: () => number
  private readonly patchThrottleMs: number
  private readonly turns = new Map<string, ActiveLarkTurnUi[]>()
  private readonly replyInThreadDisabled = new Set<string>()
  private readonly drainer: LarkReplyDrainer
  private unwatch: (() => void) | null = null

  constructor(deps: LarkBridgeDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.patchThrottleMs = deps.patchThrottleMs ?? DEFAULT_PATCH_THROTTLE_MS
    this.drainer = new LarkReplyDrainer({
      stateStore: deps.stateStore,
      getClient: deps.getClient,
      listConnectedAppIds: deps.listConnectedAppIds,
      getBotNameForApp: deps.getBotNameForApp,
      replyJournal: deps.replyJournal,
      replyInThreadDisabled: this.replyInThreadDisabled,
      recallStatusCard: (client, externalId, deliveryIds) =>
        recallAnsweredTurnCards(this.turns, client, externalId, deliveryIds, deps.stateStore),
      sweepOrphanStatusCards: (journal, client, appId) =>
        sweepOrphanLarkStatusCards(this.turns, deps.stateStore, journal, client, appId),
      retryBaseMs: deps.outboxRetryBaseMs
    })
  }

  startWatching(): void {
    const seam = this.unwatch ? null : this.deps.seam()
    if (!seam) {
      return
    }
    this.unwatch = seam.watch(this.deps.host(), (event) => {
      void this.handleSeamEvent(event).catch((err: unknown) =>
        console.warn('[lark-bridge] seam event error', err)
      )
    })
  }

  stopWatching(): void {
    this.unwatch?.()
    this.unwatch = null
    this.turns.clear()
    this.drainer.stop()
  }

  clearApp(appId: string): void {
    const prefix = `${appId}:`
    for (const key of this.turns.keys()) {
      if (key.startsWith(prefix)) {
        this.turns.delete(key)
      }
    }
    for (const key of this.replyInThreadDisabled) {
      if (key.startsWith(prefix)) {
        this.replyInThreadDisabled.delete(key)
      }
    }
    this.drainer.clearApp(appId)
  }

  drainReplies(onlyAppId?: string): Promise<void> {
    return this.drainer.drain(onlyAppId)
  }

  /** The message is already marked seen, so a redelivery is ignored: a failure is said, not silent. */
  dispatchInbound(routed: LarkRoutedMessage): Promise<void | 'refused'> {
    return this.dispatch(routed).catch((error: unknown) => {
      if (!routed.signal?.aborted) {
        void notifyLarkDispatchFailed(this.deps.getClient(routed.app.appId), routed.event.messageId)
      }
      throw error
    })
  }

  private async dispatch(routed: LarkRoutedMessage): Promise<void | 'refused'> {
    const seam = this.deps.seam()
    const client = this.deps.getClient(routed.app.appId)
    if (!seam || !client) {
      return 'refused'
    }
    this.startWatching()
    void client.addReaction(routed.event.messageId, ACK_REACTION_EMOJI).catch(() => undefined)

    let containerId = routed.event.chatId
    let statusMessageId: string | undefined
    let replyToMessageId: string | undefined = routed.event.messageId
    if (routed.isGroup && routed.existingThreadId) {
      containerId = routed.existingThreadId
      replyToMessageId = routed.existingRootMessageId ?? routed.event.messageId
    } else if (routed.isGroup) {
      const opened = await openLarkGroupThread(
        client,
        routed,
        this.replyInThreadDisabled,
        this.deps.stateStore,
        this.now
      )
      containerId = opened.threadId
      statusMessageId = opened.statusMessageId
    }

    const externalId = larkConversationExternalId(routed.app.appId, containerId)
    const now = this.now()
    const turn: ActiveLarkTurnUi = {
      appId: routed.app.appId,
      botName: routed.bot.name,
      chatId: routed.event.chatId,
      replyToMessageId: routed.isGroup ? replyToMessageId : undefined,
      isGroup: routed.isGroup,
      deliveryIds: [routed.event.messageId],
      statusMessageId,
      lastPatchedAt: now,
      startedAt: now
    }
    const release = (merge: boolean) =>
      releaseTurnSlot(this.turns, client, externalId, turn, merge, this.deps.stateStore)
    await activateTurnStatusCard({
      turns: this.turns,
      turn,
      externalId,
      stateStore: this.deps.stateStore,
      client,
      signal: routed.signal,
      replyInThreadDisabled: this.replyInThreadDisabled
    })
    if (routed.signal?.aborted) {
      await release(false)
      return 'refused'
    }

    const asker = buildConnectorAsker(routed)
    const reply = { account: larkReplyAccount(routed.app.appId) }
    const key = { source: 'lark' as const, externalId }
    const host = this.deps.host()
    const sendPromise = seam.linkedChat(key, routed.bot.id)
      ? seam.send(host, key, routed.event.messageId, { text: routed.text, asker, reply })
      : seam
          .start(host, key, routed.event.messageId, {
            agent: routed.bot.agent,
            target: { kind: routed.isGroup ? 'bot' : 'bot-chat', botId: routed.bot.id },
            prompt: routed.text,
            asker,
            reply
          })
          .then((s) => s.initial)
    let delivery
    try {
      delivery = await sendPromise
    } catch (error) {
      await release(false)
      throw error
    }
    if (delivery.outcome !== 'accepted' || delivery.inTurn) {
      await release(delivery.outcome === 'accepted')
    }
    return delivery.outcome === 'refused' ? 'refused' : undefined
  }

  answerPrompt(prompt: LarkPendingPrompt, optionId: string, actorOpenId: string): Promise<boolean> {
    return answerLarkPrompt(this.deps, prompt, optionId, actorOpenId)
  }

  cancelConversation(appId: string, externalId: string): Promise<boolean> {
    return cancelLarkConversation(this.deps, this.now, appId, externalId)
  }

  private async handleSeamEvent(event: ConversationSnapshot | ConversationEvent): Promise<void> {
    if (event.kind === 'snapshot' || event.conversation.source !== 'lark') {
      return
    }
    const { externalId } = event.conversation
    const parsed = parseLarkConversationExternalId(externalId)
    const client = parsed ? this.deps.getClient(parsed.appId) : null
    const queue = this.turns.get(externalId)
    const turn = queue?.[0]
    if (!parsed || !client || !queue || !turn || (event.kind === 'turn-ended' && event.mirror)) {
      return deliverLarkMirrorTurn(this.deps, this.replyInThreadDisabled, client, event)
    }
    if (event.kind === 'activity') {
      const cardTurn = queue.at(-1)
      const now = this.now()
      if (!cardTurn?.statusMessageId || now - cardTurn.lastPatchedAt < this.patchThrottleMs) {
        return
      }
      cardTurn.lastPatchedAt = now
      const card = buildStatusCard({
        statusText: event.text ?? 'Working…',
        botName: cardTurn.botName,
        canStop: true,
        stopValue: { action: 'stop', externalId }
      })
      await client.patchCardMessage(cardTurn.statusMessageId, card).catch(() => undefined)
      return
    }
    if (event.kind === 'prompt' && !event.answered) {
      const registered = await postLarkPromptCard(
        client,
        turn,
        externalId,
        event.prompt,
        this.replyInThreadDisabled
      )
      if (registered) {
        this.deps.getRouter().registerPendingPrompt(registered)
      }
      return
    }
    // An end whose words another path posted is not this chat's to answer, and it must not take the
    // chat's waiting turn or its status card: those may belong to a reply still to come.
    if (event.kind === 'turn-ended' && !event.resultPostedElsewhere) {
      const ended = queue.shift()!
      if (queue.length === 0) {
        this.turns.delete(externalId)
      }
      if (ended.statusMessageId) {
        const cardId = ended.statusMessageId
        ended.statusMessageId = undefined
        await deletePendingStatusCard(client, this.deps.stateStore, ended.appId, cardId)
      }
      // Outbox-answered turns deliver via drainReplies(); deliver directly only for non-outboxed turns.
      const markdown = !event.stateOnly ? event.lastAssistantMessage?.trim() : undefined
      if (markdown) {
        const tookSec = Math.max(1, Math.round((this.now() - ended.startedAt) / 1_000))
        await deliverLarkAnswer(client, ended, markdown, `${ended.botName} · Took ${tookSec}s`, {
          replyInThreadDisabled: this.replyInThreadDisabled
        }).catch((error: unknown) =>
          console.warn('[lark-bridge] direct turn-end delivery failed', error)
        )
      }
    }
  }
}
