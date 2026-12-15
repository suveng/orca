// Lark Open API failures: the error type, the codes that mean retry, and the ones that mean re-auth.

const TOKEN_EXPIRED_CODES = new Set([99991661, 99991663, 99991664])
const RATE_LIMIT_CODE = 99991400
const AUTH_ERROR_CODES = new Set([10003, 10014, 20001, 99991660, 99991665])
const PERMISSION_PENDING_CODES = new Set([99991672, 99991679, 99991668, 230027, 10012])

export type LarkApiErrorRecord = {
  at: number
  path: string
  httpStatus: number
  code: number | null
}

export class LarkApiError extends Error {
  readonly httpStatus: number
  readonly code: number | null
  readonly apiMessage: string
  readonly path: string
  readonly retryAfterSec: number | null

  constructor(options: {
    httpStatus: number
    code: number | null
    apiMessage: string
    path: string
    retryAfterSec?: number | null
  }) {
    super(
      `Lark API error on ${options.path} (HTTP ${options.httpStatus}, code ${options.code ?? 'none'}): ${options.apiMessage}`
    )
    this.name = 'LarkApiError'
    this.httpStatus = options.httpStatus
    this.code = options.code
    this.apiMessage = options.apiMessage
    this.path = options.path
    this.retryAfterSec = options.retryAfterSec ?? null
  }
}

export const isLarkTokenExpiredError = (error: unknown): boolean =>
  error instanceof LarkApiError && error.code !== null && TOKEN_EXPIRED_CODES.has(error.code)

export const isLarkRateLimitError = (error: LarkApiError): boolean =>
  error.httpStatus === 429 || error.code === RATE_LIMIT_CODE

/** Network failures, timeouts, 5xx and rate limits; other API refusals won't improve on retry. */
export const isLarkTransientError = (error: unknown): boolean =>
  !(error instanceof LarkApiError) ||
  error.httpStatus >= 500 ||
  error.httpStatus === 408 ||
  isLarkRateLimitError(error)

// Sending needs a chat the bot can still post in. 230034 is an invalid receive_id, 232009 a
// dissolved chat, 230002 a bot no longer in the chat (Lark's im/v1/message/create error table);
// 230001 is the generic "invalid request parameter" and says nothing about the chat.
const CHAT_GONE_CODES = new Set([230002, 230034, 232009])

/** A stored chat id Lark no longer accepts, so the caller can forget it and address the owner instead. */
export const isLarkChatGoneError = (error: unknown): boolean =>
  error instanceof LarkApiError && error.code !== null && CHAT_GONE_CODES.has(error.code)

export const isLarkAuthErrorCode = (code: number): boolean => AUTH_ERROR_CODES.has(code)

export const isLarkAuthError = (error: unknown): boolean =>
  error instanceof LarkApiError &&
  (error.httpStatus === 401 || (error.code !== null && isLarkAuthErrorCode(error.code)))

export function isLarkPermissionPendingError(error: unknown): boolean {
  if (!(error instanceof LarkApiError)) {
    return false
  }
  if (error.code !== null && PERMISSION_PENDING_CODES.has(error.code)) {
    return true
  }
  const msg = error.apiMessage.toLowerCase()
  return msg.includes('im:message.group_msg') || msg.includes('approval') || msg.includes('scope')
}
