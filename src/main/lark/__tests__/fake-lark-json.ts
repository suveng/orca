// JSON helpers shared by the fake Lark HTTP routes.
import type { ServerResponse } from 'node:http'

export function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(payload))
}

export function readFakeRecord(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrowed to plain object.
      return parsed as Record<string, unknown>
    }
  } catch {}
  return {}
}

export const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
