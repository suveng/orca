// Message lookup, resource download and card patch/delete routes for FakeLarkServer.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFakeRecord, sendJson, str } from './fake-lark-json'
import type { FakeLarkAppConfig, FakeLarkHttpState } from './fake-lark-http'

const MESSAGE_PATH = /^\/open-apis\/im\/v1\/messages\/([^/]+)$/

/** Handles the routes keyed by one message id; false means the caller keeps routing. */
export function handleFakeLarkMessageRoutes(
  app: FakeLarkAppConfig,
  state: FakeLarkHttpState,
  req: IncomingMessage,
  path: string,
  body: string,
  res: ServerResponse
): boolean {
  const msgMatch = MESSAGE_PATH.exec(path)
  if (msgMatch && req.method === 'GET') {
    const item = app.messages?.[msgMatch[1]!]
    sendJson(res, 200, { code: 0, data: { items: item ? [item] : [] } })
    return true
  }
  if (path.includes('/resources/') && req.method === 'GET') {
    const key = req.url!.split('/messages/')[1]!
    app.resourceReads?.push(key)
    const bytes = app.resources?.get(key)
    if (bytes) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
      res.write(bytes)
      res.end()
    } else {
      sendJson(res, 400, { code: 230027, msg: 'missing permission' })
    }
    return true
  }
  if (msgMatch && (req.method === 'PATCH' || req.method === 'DELETE')) {
    const data = req.method === 'PATCH' ? readFakeRecord(body) : {}
    state.ops.push({
      kind: req.method === 'PATCH' ? 'patch' : 'delete',
      messageId: msgMatch[1]!,
      ...(req.method === 'PATCH' ? { content: str(data.content) } : {})
    })
    sendJson(res, 200, { code: 0 })
    return true
  }
  return false
}
