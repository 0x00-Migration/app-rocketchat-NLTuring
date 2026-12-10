// node:http 适配层：把 req/res 转成路由层用的 Request / Response，并处理 WebSocket 升级。
import { handleRequest, userByToken } from './http.js'
import { addClient } from './realtime.js'
import { wsAccept, textFrame, controlFrame, readFrames } from './ws.js'

const MAX_BODY = 32 * 1024 * 1024 + 1024

async function toRequest(req, signal) {
  const headers = new Headers()
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item)
  }
  const method = req.method ?? 'GET'
  let body
  if (method !== 'GET' && method !== 'HEAD') {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > MAX_BODY) return null
      chunks.push(chunk)
    }
    body = Buffer.concat(chunks)
  }
  const url = new URL(req.url ?? '/', `http://${req.headers.host || 'localhost'}`)
  return new Request(url, { method, headers, body, signal })
}

async function send(response, req, res) {
  const head = {}
  for (const [name, value] of response.headers) head[name] = value
  res.writeHead(response.status, head)
  if (!response.body || req.method === 'HEAD') {
    res.end()
    return
  }
  const reader = response.body.getReader()
  let closed = false
  res.on('close', () => {
    if (!res.writableFinished) {
      closed = true
      reader.cancel().catch(() => {})
    }
  })
  for (;;) {
    const { done, value } = await reader.read()
    if (done || closed || res.destroyed) break
    res.write(value)
  }
  if (!res.destroyed) res.end()
}

const notFound = () =>
  new Response(JSON.stringify({ error: '接口不存在' }), { status: 404, headers: { 'content-type': 'application/json' } })

export function createHttpHandler() {
  return (req, res) => {
    const aborted = new AbortController()
    res.on('close', () => {
      if (!res.writableFinished) aborted.abort()
    })
    const run = async () => {
      const request = await toRequest(req, aborted.signal)
      if (!request) {
        res.writeHead(413, { 'content-type': 'application/json' }).end(JSON.stringify({ error: '请求体太大' }))
        return
      }
      const response = await handleRequest(request)
      await send(response ?? notFound(), req, res)
    }
    run().catch((error) => {
      console.error('[api]', error)
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: String(error?.message || error).split('\n')[0] }))
    })
  }
}

// WebSocket 升级：按查询参数里的 token 认人，握手后把这个连接挂到该用户上。
export async function handleUpgrade(req, socket, head) {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const key = req.headers['sec-websocket-key']
  if (url.pathname !== '/ws' || !key) {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
    return
  }
  const user = await userByToken(url.searchParams.get('token') ?? '')
  if (!user) {
    socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
    return
  }
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${wsAccept(String(key))}\r\n\r\n`,
  )
  socket.setNoDelay?.(true)
  let open = true
  const remove = addClient(user, (payload) => {
    if (open) socket.write(textFrame(JSON.stringify(payload)))
  })
  const drop = () => {
    open = false
    remove()
  }
  let pending = head?.length ? Buffer.from(head) : Buffer.alloc(0)
  socket.on('data', (chunk) => {
    const result = readFrames(chunk, pending)
    pending = result.rest
    for (const frame of result.frames) {
      if (frame.opcode === 0x8) {
        if (open) socket.write(controlFrame(0x8))
        socket.end()
        drop()
        return
      }
      if (frame.opcode === 0x9 && open) socket.write(controlFrame(0xA, frame.data))
    }
    if (result.overflow) {
      socket.destroy()
      drop()
    }
  })
  socket.on('close', drop)
  socket.on('error', drop)
}
