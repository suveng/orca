# Personal Weixin Connector

Connect an Orca bot to one personal Weixin account so you can ask it questions from a normal WeChat one-to-one chat. This connector is **reply-only**: Orca answers in the one-to-one chat that is linked to the bot's chat, and a turn that chat didn't ask for (a worker reporting back, words typed in Orca) is mirrored into it too. It never starts a chat, never posts to a group, and never sends files.

Orca talks to Tencent's own iLink bot API over outbound HTTPS from the computer (or paired `orca serve` host) hosting the bot. Nothing goes through Orca Cloud.

The wire protocol below is taken from Tencent's published reference: <https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol.md>. Two things are **not** established by that document and are treated as unverified here: whether group mentions reach the bot with a usable reply target, and whether a scanned account id equals the `from_user_id` on later messages. That is why this first version answers only private messages and only after you confirm the owner locally.

## Setup

1. Open the bot in Orca and go to **Connectors → Add → WeChat**.
2. A sign-in QR appears. Scan it with the WeChat account that will talk to the bot.
3. If WeChat asks for digits, type them into the dialog; they are sent only to Weixin.
4. The card shows **Confirm the owner** until you say so. The first message from an unknown account only records that account as a candidate: nothing is answered and the bot does not wake until you confirm that it is yours. Confirming takes effect immediately in the running host — no restart and no second scan — and the account it belongs to is the one being listened to when you confirm.

One account per bot. Scanning again for the **same** account keeps the owner you confirmed and the message cursor, claims and dedupe progress, but retires every reply context the previous sign-in held, so nothing from before the scan is posted afterwards. That cleanup happens after the previous sign-in's poller and any batch it was handling have finished, so a message that was already in flight cannot write a context back or be answered through the new sign-in. Scanning a **different** account removes the old account entirely (see _Disconnect_).

Retiring contexts never opens a new Orca chat: the next message from the same person continues the chat that is already linked there.

## Using It

- Send the bot a direct message from the confirmed account. Orca answers in that same chat.
- Plain text only: images, voice, files and video are ignored.
- Group messages are refused outright: the published protocol does not document a reliable group mention or reply target, so Orca does not pretend to support it.

## What You Get

- **State on the card**: listening, reconnecting, paused by Weixin (with the time it resumes), signed out, or reply paused, with the reason.
- **Retry**: restarts listening without rescanning, from the same message cursor. It is not offered while Weixin has paused the account: that pause is honoured, and a Retry request during it is refused rather than used to skip the wait.
- **Scan again**: a new sign-in QR, e.g. after Weixin rejected the old sign-in.
- **Disconnect**: stops listening on this computer, removes the stored sign-in, deletes the message cursor, the seen-message claims, every reply context for that account and the record of which unasked turns were already posted, and marks its still-owed answers handled so no record dangles.
- **Export diagnostics**: states, transitions, sanitized API errors and ignore counts for that account only. Never the token, the QR content, the account id, the host name or message text.

## Message Cursor and Restarts

`getupdates` is a long poll carrying `get_updates_buf`; Orca keeps exactly one poll in flight per account and saves the cursor only after a whole batch has been handled. A crash or a failed batch therefore replays from the same cursor, and each message is claimed by `message_id` (or `client_id`) before any work starts, so a replay is not handled twice and does not wake the bot again. Claims are kept for a day. A message with neither id cannot be deduped, so it is dropped and counted as `no_message_id`.

The protocol's `ret: -14` answer pauses the account for an hour; Orca records the pause, stops polling and waits it out — Retry does not bypass it. The pause is re-checked while it waits, so polling resumes by itself when the deadline passes, and the card shows the resume time only while it is still ahead. A 401/403 stops the poller and shows **Signed out**.

## Replies

Each answer is posted with the `context_token` of the message it answers, kept per inbound message rather than per conversation. If you send A and then B, A's answer takes A's own token even when B has already arrived or finished first; an answer never borrows the conversation's newest token. (A turn nobody asked for is not an answer to a message, and does use the chat's newest still-valid context — see _Turns nobody asked for_.) When one answer covers several queued messages, it takes the token of the batch's earliest message, so a merged answer still targets a message in that batch (and falls back to the earliest still-valid message of that batch, see below).

An answer is only sent when the store still holds that exact message's context and it belongs to the same account and person:

- no context for that message (never seen, or retired with a new sign-in), another person's context, or an answer that did not come from Weixin at all: nothing is sent, the reason shows on the card (`reply_context_missing`), and the pending answer is not retried forever.
- a context older than 24 hours is stale for **that message only**. Its own context is retired (`reply_context_stale`); other messages in the same chat keep theirs, so a newer question still gets answered.
- Weixin refusing this message's token (`ret` with a business error) also retires only that message's context. A refused sign-in (HTTP 401/403) is account-level: every context that sign-in held is retired, because the credential itself is gone.
- When one answer covers several queued messages, it is sent with the context of the batch's earliest message. If that message's context is missing or stale **and nothing has been sent for that answer yet**, the earliest still-valid context among the messages of that same merged answer is used instead. It never borrows the chat's newest message or another sign-in's context; with no usable context the answer is marked undelivered (`reply_context_missing`/`reply_context_stale`) rather than sent somewhere else.
- An answer whose rows arrive across more than one outbox page is posted once; the remaining rows of that answer are only marked handled.
- A later answer that does arrive clears the reason, so **Reply paused** does not stick after the connector works again.

Partial-success caveat: a long answer is split into a few text messages, and if a later part fails on the network the whole answer stays owed, so the already-sent parts are sent again on the retry. Orca does not switch the retry to another context or conversation.

### Turns nobody asked for

A turn in the linked chat that no WeChat message started still answers in that same chat when the chat's conversation is this WeChat DM: a background worker reporting back and waking the chat, or words typed in Orca. Its reply is posted into the DM with the **newest valid context** this account still holds for that conversation (same account, same confirmed owner, same sign-in, under 24 hours old), split at the same text size as any other answer.

- This only mirrors into a conversation that already exists. Nothing here starts a chat, and nothing is posted to a group or to anyone who is not the confirmed owner.
- The chat is one chat whichever DM wrote to it last: if you have since written from Feishu/Lark, the link names that DM and the unasked turn is Feishu's business, not WeChat's. Orca never posts the same turn to both.
- A turn WeChat did ask for is never mirrored: it goes through the reply outbox described above, so an answer is posted once, not twice.
- With no context left for that conversation, or one older than 24 hours, nothing is sent; the card shows `reply_context_missing` / `reply_context_stale`, exactly as for an ordinary answer.
- A long reply is split at the same text size as any other answer, and a later part that fails on the network leaves it **truncated** in the DM: the mirror has no durable retry queue (unlike an owed outbox answer), and it keeps the turn's claim rather than risk a second copy.
- Each unasked turn is posted at most once. The claim is kept on disk for two days and the send id is derived from the turn, so a repeated turn-end event, or a restarted host replaying the same turn, does not post it again. A turn that began before the watch has no turn start to name it, so its end's clock stands in: that same end still dedupes after a restart, but two ends of such a turn at different clocks could post twice.

Automations still cannot post on their own: an automation that runs _in that conversation_ answers in it like any other turn, but nothing can start a WeChat chat.

## Not in This Version

Multiple accounts per bot, media, group mentions, starting a chat (proactive sends) and typing indicators are not implemented. Only the official hosts are accepted: an API base or redirect host that is not `https://ilinkai.weixin.qq.com` (or another `*.weixin.qq.com` / `*.wx.qq.com` host) is refused before a request is made. A redirect host is followed for sign-in status polls only; the bind QR itself is always fetched from `https://ilinkai.weixin.qq.com`, and a status poll is bounded at 35 seconds, as the published client does.

Messages refused before any work starts are counted under their reason: `group_message`, `from_bot`, `not_owner`, `no_owner`, `no_text`, `no_context`, `no_message_id` and `duplicate`.

## Troubleshooting

- **Signed out**: Weixin rejected the stored sign-in. Click **Scan again**.
- **Reply paused**: the conversation the answer belonged to is gone. Send the bot a new message.
- **Paused by Weixin**: the API answered `ret: -14`. Wait it out; the card shows when it resumes, and Retry is not offered for the duration.
- **Nothing happens after confirming the owner**: only direct messages from that exact account id are answered, and only plain text.
