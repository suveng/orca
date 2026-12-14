// @vitest-environment happy-dom
// The editor's Send results to row when the result would go to the bot's Feishu DM: it must name the
// app that would send, or say the destination cannot be delivered to and where to fix that.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { AutomationBotTarget } from '../../../../../shared/automations/automation-definition'
import type { Bot, BotLarkApp } from '../../../../../shared/bot-types'
import { AutomationBotTargetFields } from './AutomationBotTargetFields'

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'api')
})

type LiveApp = {
  appId: string
  ownerOpenId?: string
  wsState?: 'connected' | 'failed'
  wsFailureReason?: 'auth_error'
}

/** What the host's own status says about a bot's apps: only this can mean "unpaired". */
function stubLarkState(apps: LiveApp[]): Promise<void> {
  Reflect.set(window, 'api', {
    runtime: {
      call: async (args: { method: string; params?: unknown }) => {
        if (args.method === 'bots.lark.state') {
          return {
            ok: true,
            result: {
              ok: true,
              value: {
                apps: apps.map((app) => ({
                  appId: app.appId,
                  region: 'lark',
                  botId: 'bot-scout',
                  wsState: app.wsState ?? 'connected',
                  ...(app.wsFailureReason ? { wsFailureReason: app.wsFailureReason } : {}),
                  ...(app.ownerOpenId ? { ownerOpenId: app.ownerOpenId } : {})
                }))
              }
            }
          }
        }
        return { ok: true, result: { ok: true, value: {} } }
      }
    }
  })
  return refreshBotLark(LOCAL_EXECUTION_HOST_ID).then(() => undefined)
}

const APP_A: BotLarkApp = {
  appId: 'cli_a1b2c3d4e5f60001',
  region: 'lark',
  botName: 'Work Helper',
  tenantName: 'Northstar Labs',
  ownerOpenId: 'ou_owner_ada'
}
const APP_B: BotLarkApp = { ...APP_A, appId: 'cli_b1b2c3d4e5f60002', botName: 'Scout Two' }

const bot = (options: {
  apps: BotLarkApp[]
  preferred?: string
  notify?: Bot['preferredNotify']
  telegram?: boolean
}): Bot => ({
  id: 'bot-scout',
  name: 'Scout',
  hostId: 'local',
  folder: 'scout',
  folderWorkspaceId: 'fw-scout',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  larkApps: options.apps,
  ...(options.telegram
    ? { telegramBots: [{ telegramBotId: '7000000001', botUsername: 'scout_bot' }] }
    : {}),
  ...(options.preferred ? { preferredLarkAppId: options.preferred } : {}),
  ...(options.notify ? { preferredNotify: options.notify } : {}),
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
})

/** Radix opens its list from the keyboard; arrows also work in happy-dom. */
function openMenu(trigger: HTMLElement): void {
  trigger.focus()
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
}

function renderFields(which: Bot, resultsTo: AutomationBotTarget['resultsTo'] = 'feishu') {
  const changes: AutomationBotTarget[] = []
  render(
    <AutomationBotTargetFields
      target={{ botId: which.id, runsIn: 'new', resultsTo }}
      bot={which}
      threadReplies
      hasEventThread={false}
      onChange={(next) => changes.push(next)}
    />
  )
  return {
    trigger: screen.getByRole('combobox', { name: 'Send results to' }),
    hint: () => screen.queryByTestId('feishu-app-hint'),
    notifyHint: () => screen.queryByTestId('preferred-notify-hint'),
    changes
  }
}

describe('Send results to, when the Feishu DM needs an app', () => {
  it('names the bot’s preferred app and says the result goes through it', () => {
    const { trigger, hint } = renderFields(bot({ apps: [APP_A, APP_B], preferred: APP_B.appId }))
    expect(trigger.textContent).toContain('Your Feishu DM · Scout Two')
    expect(hint()?.textContent).toBe('Sends through Scout Two · f60002 — this bot’s preferred app.')
  })

  it('uses the only app without asking for a preference', () => {
    const { trigger, hint } = renderFields(bot({ apps: [APP_A] }))
    expect(trigger.textContent).toContain('Your Feishu DM · Work Helper')
    expect(hint()?.textContent).toBe('Sends through Work Helper · f60001.')
  })

  it('names no app and points at the setting when several are bound and none is preferred', () => {
    const { trigger, hint } = renderFields(bot({ apps: [APP_A, APP_B] }))
    expect(trigger.textContent).toContain('Your Feishu DM (no preferred app)')
    expect(hint()?.textContent).toContain(
      'Choose a preferred Feishu / Lark app for Scout in Settings'
    )
  })

  it('shows that setting even before this task picks Feishu', () => {
    const { hint } = renderFields(bot({ apps: [APP_A, APP_B] }), 'chat')
    expect(hint()?.textContent).toContain('Settings, Bots, Connectors')
  })

  it('keeps a saved Feishu task visible but says the preferred app is disconnected', () => {
    const { trigger, hint, changes } = renderFields(bot({ apps: [APP_A], preferred: APP_B.appId }))
    // Saved on Feishu: still shown, with the reason, and not quietly switched to another destination.
    expect(trigger.textContent).toContain('Your Feishu DM (app disconnected)')
    expect(hint()?.textContent).toBe(
      'The preferred Feishu / Lark app is disconnected, so this can’t be posted. Choose a preferred app for Scout in Settings, Bots, Connectors.'
    )
    expect(changes).toEqual([])
  })

  it('does not offer the Feishu DM as a new destination while the preferred app is gone', () => {
    // A task not on Feishu sees the reason; the item itself is not selectable (except to keep a value).
    const { trigger, hint } = renderFields(bot({ apps: [APP_A], preferred: APP_B.appId }), 'chat')
    expect(hint()?.textContent).toContain('disconnected')
    openMenu(trigger)
    const option = screen.getByRole('option', { name: /app disconnected/ })
    expect(option.getAttribute('aria-disabled')).toBe('true')
  })

  it('does not offer it either when several apps are bound and none is preferred', () => {
    const { trigger } = renderFields(bot({ apps: [APP_A, APP_B] }), 'chat')
    openMenu(trigger)
    const option = screen.getByRole('option', { name: /no preferred app/ })
    expect(option.getAttribute('aria-disabled')).toBe('true')
  })

  it('keeps the saved Feishu option selectable so a person can keep it', () => {
    const { trigger } = renderFields(bot({ apps: [APP_A, APP_B] }))
    openMenu(trigger)
    const option = screen.getByRole('option', { name: /no preferred app/ })
    expect(option.getAttribute('aria-disabled')).not.toBe('true')
  })

  it('says the chosen app still needs pairing when the host says so, not that it can post', async () => {
    await stubLarkState([{ appId: APP_A.appId }])
    const { hint } = renderFields(bot({ apps: [APP_A] }))
    await waitFor(() =>
      expect(hint()?.textContent).toBe(
        'Sends through Work Helper · f60001, but that app has no paired owner yet: message it from the owner’s Feishu account and send the pairing code.'
      )
    )
  })

  it('keeps claiming the app sends once the host reports it paired', async () => {
    await stubLarkState([{ appId: APP_A.appId, ownerOpenId: 'ou_owner_ada' }])
    const { hint } = renderFields(bot({ apps: [APP_A] }))
    await waitFor(() => expect(hint()?.textContent).toBe('Sends through Work Helper · f60001.'))
  })

  it('does not call an old app unpaired just because the host lists no status for it', async () => {
    // The record may be missing owner metadata on an older link; only an explicit host entry counts.
    await stubLarkState([])
    const { hint } = renderFields(bot({ apps: [APP_A] }))
    expect(hint()?.textContent).toBe('Sends through Work Helper · f60001.')
  })
})

describe('Send results to, when they go to the preferred notification connector', () => {
  it('names the target the send would use, and where to change it', async () => {
    await stubLarkState([{ appId: APP_A.appId, ownerOpenId: APP_A.ownerOpenId }])
    const { trigger, notifyHint } = renderFields(
      bot({ apps: [APP_A], notify: { connector: 'lark', appId: APP_A.appId } }),
      'preferred'
    )
    await waitFor(() =>
      expect(notifyHint()?.textContent).toBe(
        'Sends to Work Helper on Feishu / Lark. Change it for Scout in Settings, Bots, Connectors.'
      )
    )
    expect(trigger.textContent).toContain('Preferred notification connector · Work Helper')
  })

  it('does not offer it as a new destination when the bot has no preferred connector', () => {
    const { trigger, notifyHint } = renderFields(bot({ apps: [APP_A] }), 'chat')
    openMenu(trigger)
    const option = screen.getByRole('option', { name: /none chosen/ })
    expect(option.getAttribute('aria-disabled')).toBe('true')
    expect(notifyHint()).toBeNull()
  })

  it('says the target’s credentials were rejected instead of promising a send', async () => {
    await stubLarkState([
      {
        appId: APP_A.appId,
        ownerOpenId: APP_A.ownerOpenId,
        wsState: 'failed',
        wsFailureReason: 'auth_error'
      }
    ])
    const { trigger, notifyHint } = renderFields(
      bot({ apps: [APP_A], notify: { connector: 'lark', appId: APP_A.appId } }),
      'preferred'
    )
    await waitFor(() =>
      expect(notifyHint()?.textContent).toBe(
        'That target is disconnected: its service rejected the saved credentials, so this would send nothing. Reconnect it, then try again.'
      )
    )
    expect(trigger.textContent).toContain('credentials rejected')
  })
})
