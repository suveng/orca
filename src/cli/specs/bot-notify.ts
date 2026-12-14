// `orca bot notify`: this bot's own message to the notification target its owner chose for news
// nobody addressed, and nothing at all when that target is missing, gone, unpaired or off.
import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { TEXT_FILE } from './slack'

export const BOT_NOTIFY_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'notify'],
    summary:
      "Tell this bot's owner something through the notification target they chose, when they named no connector",
    usage: 'orca bot notify (<text> | --text-file <path|->) [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'text', 'text-file'],
    notes: [
      "Run it from a bot's chat or one of its automation runs: it acts as that bot, and only its owner can be told.",
      "The destination is the bot owner's preferred notification connector (Settings, Bots, Connectors): one Feishu / Lark app or Telegram bot, already paired with them. Use it when the owner asked to hear about something without naming a connector, such as 'send me the results'; a directed question is still answered where it was asked.",
      'With no preferred target, or one that was removed, unpaired or switched off, nothing is sent and the command says which setting to fix; it never picks another connector, app or person. A named destination keeps its own command (`orca feishu post --app`, `orca slack post`, `orca bot reply`).',
      TEXT_FILE
    ]
  }
]
