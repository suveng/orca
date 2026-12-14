import { describe, expect, it } from 'vitest'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import { normalizeLoadedAutomationRuns } from '../persistence/loading-store/profile-loading/normalize-loaded-state-collections'
import type { PersistedState } from '../../shared/orca-profiles/persisted-state-types'
import {
  deliverBotRunResult,
  type BotRunDeliveryDependencies,
  type BotRunResult
} from './bot-run-results'

const NOTICE =
  "This run's message was answered together with another message, so its result wasn't posted."

describe('a run answered together with another message', () => {
  it('completes: its prompt was handled in the turn that answered it', async () => {
    const completion = await deliverBotRunResult(
      {} as BotRunDeliveryDependencies,
      {
        ended: { unavailable: 'shared' }
      } as BotRunResult
    )
    expect(completion).toEqual({ status: 'completed', outputSnapshot: null, error: NOTICE })
  })

  it('reads as completed when an older build stored it as failed', () => {
    const run = {
      id: 'r1',
      automationId: 'a1',
      runNumber: 25,
      status: 'dispatch_failed',
      error: NOTICE,
      createdAt: 1,
      scheduledFor: 1
    } as AutomationRun
    const other = { ...run, id: 'r2', runNumber: 26, error: 'Could not start.' }
    let saved = false
    const runs = normalizeLoadedAutomationRuns(
      { automationRuns: [run, other] } as PersistedState,
      () => (saved = true)
    )
    expect(runs.map((r) => r.status)).toEqual(['completed', 'dispatch_failed'])
    expect(saved).toBe(true)
  })
})

describe('a run whose result goes to the owner’s Feishu DM', () => {
  const result = (sessionId: string): BotRunResult =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliverBotRunResult reads only these fields.
    ({
      automation: { id: 'auto-1', name: 'Nightly check', dtstart: 1 },
      run: { id: 'run-1', trigger: 'scheduled' },
      bot: { id: 'bot-scout', name: 'Scout', agent: 'claude' },
      target: { runsIn: 'chat', resultsTo: 'feishu', letBotReact: false },
      sessionId,
      ended: { outcome: 'success', message: 'All green.' }
    }) as BotRunResult

  it('skips the proactive post when the run happened in that DM, which the mirror answers', async () => {
    let posted = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the deps this branch reads.
    const deps = {
      runsInOwnerDm: (sessionId: string) => sessionId === 'chat-owner-dm',
      postToFeishuOwner: async () => {
        posted += 1
        return { ok: true }
      }
    } as unknown as BotRunDeliveryDependencies

    const completion = await deliverBotRunResult(deps, result('chat-owner-dm'))
    expect(completion.error).toBeUndefined()
    expect(posted).toBe(0)
  })

  it('posts it anywhere else', async () => {
    let posted = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the deps this branch reads.
    const deps = {
      runsInOwnerDm: (sessionId: string) => sessionId === 'chat-owner-dm',
      postToFeishuOwner: async () => {
        posted += 1
        return { ok: true }
      }
    } as unknown as BotRunDeliveryDependencies

    const completion = await deliverBotRunResult(deps, result('chat-elsewhere'))
    expect(completion.error).toBeUndefined()
    expect(posted).toBe(1)
  })
})

describe('a run whose result goes to the bot’s preferred notification connector', () => {
  const result = (sessionId: string): BotRunResult =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliverBotRunResult reads only these fields.
    ({
      automation: { id: 'auto-1', name: 'Nightly check', dtstart: 1 },
      run: { id: 'run-1', trigger: 'scheduled' },
      bot: { id: 'bot-scout', name: 'Scout', agent: 'claude' },
      target: { runsIn: 'chat', resultsTo: 'preferred', letBotReact: false },
      sessionId,
      ended: { outcome: 'success', message: 'All green.' }
    }) as BotRunResult

  it('posts once through the preferred target, even when the run happened in an owner DM', async () => {
    const posted: { text: string; uuid: string }[] = []
    let feishuPosts = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the deps this branch reads.
    const deps = {
      // The mirror answered that DM already for the Feishu path; this path owns the delivery itself.
      runsInOwnerDm: () => true,
      postToFeishuOwner: async () => {
        feishuPosts += 1
        return { ok: true }
      },
      postPreferredNotify: async (_bot: unknown, text: string, uuid: string) => {
        posted.push({ text, uuid })
        return { ok: true as const, connector: 'lark' as const, appId: 'cli_b', label: 'Scout' }
      }
    } as unknown as BotRunDeliveryDependencies

    const completion = await deliverBotRunResult(deps, result('chat-owner-dm'))
    expect(completion.error).toBeUndefined()
    expect(posted).toEqual([{ text: 'All green.', uuid: 'run-result:run-1' }])
    expect(feishuPosts).toBe(0)
  })

  it('sends nothing when the target is unusable, keeping the run’s result and noting why', async () => {
    const notes: { noteId: string; text: string }[] = []
    let posted = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the deps this branch reads.
    const deps = {
      postPreferredNotify: async () => {
        posted += 1
        return { ok: false as const, refusal: 'target_gone' as const, connector: 'lark' }
      },
      noteToRun: async (_sessionId: string, noteId: string, text: string) => {
        notes.push({ noteId, text })
      }
    } as unknown as BotRunDeliveryDependencies

    const completion = await deliverBotRunResult(deps, result('chat-elsewhere'))
    expect(posted).toBe(1)
    expect(completion).toMatchObject({
      status: 'completed',
      outputSnapshot: { content: 'All green.' }
    })
    expect(completion.error).toContain('no longer connected')
    expect(notes).toEqual([{ noteId: 'result-not-posted:run-1', text: completion.error ?? '' }])
  })
})

describe('a long result goes to the connector whole', () => {
  const TAIL = 'END-OF-REPORT'
  const long = (bytes: number): string =>
    `Nightly report\n${'line of the nightly report\n'.repeat(Math.ceil(bytes / 26))}${TAIL}`

  it('hands an explicit Feishu result to the Feishu layer uncut', async () => {
    const delivered: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the deps this branch reads.
    const deps = {
      postToFeishuOwner: async (_bot: unknown, text: string) => {
        delivered.push(text)
        return { ok: true }
      }
    } as unknown as BotRunDeliveryDependencies
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliverBotRunResult reads only these fields.
    const result = {
      automation: { id: 'auto-1', name: 'Nightly check', dtstart: 1 },
      run: { id: 'run-1', trigger: 'scheduled' },
      bot: { id: 'bot-scout', name: 'Scout', agent: 'claude' },
      target: { runsIn: 'new', resultsTo: 'feishu', letBotReact: false },
      sessionId: 'chat-elsewhere',
      ended: { outcome: 'success', message: long(30 * 1024) }
    } as BotRunResult
    const completion = await deliverBotRunResult(deps, result)
    expect(completion.error).toBeUndefined()
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toBe(long(30 * 1024))
    expect(delivered[0]).not.toContain('cut short here')
  })

  it('hands a preferred-notification result to the notch connector uncut, as bot notify does', async () => {
    const delivered: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the deps this branch reads.
    const deps = {
      postPreferredNotify: async (_bot: unknown, text: string) => {
        delivered.push(text)
        return { ok: true, connector: 'lark', appId: 'cli_b', label: 'Scout Two' }
      }
    } as unknown as BotRunDeliveryDependencies
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliverBotRunResult reads only these fields.
    const result = {
      automation: { id: 'auto-1', name: 'Nightly check', dtstart: 1 },
      run: { id: 'run-1', trigger: 'scheduled' },
      bot: { id: 'bot-scout', name: 'Scout', agent: 'claude' },
      target: { runsIn: 'new', resultsTo: 'preferred', letBotReact: false },
      sessionId: 'chat-elsewhere',
      ended: { outcome: 'success', message: long(30 * 1024) }
    } as BotRunResult
    const completion = await deliverBotRunResult(deps, result)
    expect(completion.error).toBeUndefined()
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toBe(long(30 * 1024))
    expect(delivered[0]).not.toContain('cut short here')
  })
})
