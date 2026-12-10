// 实时连接：先试 WebSocket，连不上退回 SSE；两条都不通就定时重连。
// 多个窗口各开一条连接，后端按用户把事件扇出给每个窗口。
let socket = null
let source = null
let retry = null
let onEvent = null
let onLive = null

function closeTransport() {
  if (socket) {
    socket.onclose = null
    socket.onerror = null
    socket.close()
    socket = null
  }
  if (source) {
    source.close()
    source = null
  }
  if (retry) {
    clearTimeout(retry)
    retry = null
  }
}

export function stopRealtime() {
  closeTransport()
  onEvent = null
  onLive = null
}

function handle(event) {
  if (event?.type === 'ready') onLive?.(true)
  else if (event) onEvent?.(event)
}

export function startRealtime(token, handlers = {}) {
  stopRealtime()
  onEvent = handlers.onEvent
  onLive = handlers.onLive
  if (!token) return

  const useSse = () => {
    try {
      source = new EventSource(`/api/events?token=${encodeURIComponent(token)}`)
      source.onmessage = (message) => {
        try {
          handle(JSON.parse(message.data))
        } catch {}
      }
      source.onopen = () => onLive?.(true)
      source.onerror = () => {
        onLive?.(false)
        closeTransport()
        retry = setTimeout(() => startRealtime(token, handlers), 2000)
      }
    } catch {
      onLive?.(false)
      retry = setTimeout(() => startRealtime(token, handlers), 2000)
    }
  }

  try {
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
    socket = new WebSocket(`${scheme}://${location.host}/ws?token=${encodeURIComponent(token)}`)
    socket.onmessage = (message) => {
      try {
        handle(JSON.parse(message.data))
      } catch {}
    }
    socket.onopen = () => onLive?.(true)
    socket.onclose = () => {
      onLive?.(false)
      socket = null
      useSse()
    }
    socket.onerror = () => {
      socket?.close()
    }
  } catch {
    useSse()
  }
}
