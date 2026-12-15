// Card answers and Stop, sent straight to the seam so they never wait behind inbound attachments.
import type { LarkBridgeDeps } from './lark-bridge'
import { larkConversationExternalId, parseLarkConversationExternalId } from './lark-message-text'
import { patchResolvedLarkPromptCard } from './lark-prompt-delivery'
import type { LarkPendingPrompt } from './lark-router'

export async function answerLarkPrompt(
  deps: LarkBridgeDeps,
  prompt: LarkPendingPrompt,
  optionId: string,
  actorOpenId: string
): Promise<boolean> {
  const seam = deps.seam()
  const delivery = seam
    ? await seam.answer(
        deps.host(),
        { source: 'lark', externalId: prompt.externalId },
        prompt.promptId,
        optionId
      )
    : null
  if (delivery?.outcome !== 'accepted') {
    return false
  }
  void patchResolvedLarkPromptCard(
    deps.getClient(prompt.appId),
    prompt,
    optionId,
    actorOpenId,
    deps.resolveActorName
  )
  return true
}

export async function cancelLarkConversation(
  deps: LarkBridgeDeps,
  now: () => number,
  appId: string,
  externalId: string
): Promise<boolean> {
  const seam = deps.seam()
  const parsed = parseLarkConversationExternalId(externalId)
  if (!seam || !parsed || parsed.appId !== appId) {
    return false
  }
  // Resolve a provisional rootMessageId card click to its canonical threadId conversation.
  const thread = deps.stateStore.findThread(appId, { rootMessageId: parsed.containerId })
  const canonicalExternalId = thread
    ? larkConversationExternalId(appId, thread.threadId)
    : externalId
  const delivery = await seam.cancel(
    deps.host(),
    { source: 'lark', externalId: canonicalExternalId },
    `stop_${appId}_${now()}`
  )
  return delivery.outcome === 'accepted'
}
