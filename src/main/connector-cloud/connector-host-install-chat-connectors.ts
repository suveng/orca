// The two local chat connectors installed side by side: personal Weixin, then WeCom.
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from '../persistence/loading-store/store'
import { runtimeConversationHost } from '../external-conversations/external-conversation-runtime-host'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { installWeixinHost } from '../weixin/weixin-host-install'
import { installWeComHost } from '../wecom/wecom-host-install'

export function installChatConnectorHosts(input: {
  runtime: OrcaRuntimeService
  store: Store
  userDataPath: string
  stops: (() => void)[]
}): void {
  const { runtime, store, userDataPath, stops } = input
  const weixinInstall = installWeixinHost({
    deps: {
      userDataPath,
      getBots: () => store.getBots(),
      seam: () => runtime.getExternalConversationSeam(),
      host: () => runtimeConversationHost(runtime),
      updateBot: (id, updater) => runtime.bots.update(id, updater),
      onStateChanged: () => runtime.notifyBotsChanged({ kinds: ['settings'] })
    },
    // A runtime double may arrive without the slot; this write also fills it in.
    onInstance: (service) => {
      runtime.weixin = { ...runtime.weixin, service }
    }
  })
  runtime.weixin = { service: null, lifecycle: weixinInstall }
  stops.push(() => {
    runtime.weixin = { service: null, lifecycle: null }
    weixinInstall.stop()
  })

  const weComInstall = installWeComHost({
    deps: {
      userDataPath,
      getBots: () => store.getBots(),
      seam: () => runtime.getExternalConversationSeam(),
      host: () => runtimeConversationHost(runtime),
      replyJournal: () => getStructuredAgentSessionHost()?.deps.store.connectorReplies() ?? null,
      onStateChanged: () => runtime.notifyBotsChanged({ kinds: ['settings'] }),
      onOwnerPaired: async (paired) => {
        await runtime.bots
          .update(paired.botId, (saved) => ({
            wecomBots: (saved.wecomBots ?? []).map((entry) =>
              entry.wecomBotId === paired.wecomBotId
                ? { ...entry, ownerWecomUserId: paired.ownerWecomUserId }
                : entry
            )
          }))
          .catch(() => undefined)
      }
    },
    onInstance: (service) => {
      runtime.wecomHost = service
    }
  })
  runtime.wecomHostLifecycle = weComInstall
  stops.push(() => {
    runtime.wecomHostLifecycle = null
    weComInstall.stop()
  })
}
