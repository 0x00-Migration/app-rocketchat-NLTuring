// 实时推送：每个窗口一条 WebSocket（连不上退回 SSE）。后端只有一个进程，
// 事件直接按房间成员扇出，不需要外部消息中间件。
const clients = new Set()

// client 只需要一个 send(payload)。返回取消订阅的函数。
export function addClient(user, send) {
  const client = { user, send }
  clients.add(client)
  try {
    send({ type: 'ready', userId: user._id })
  } catch {}
  return () => {
    clients.delete(client)
  }
}

function deliver(client, event) {
  try {
    client.send(event)
  } catch {
    clients.delete(client)
  }
}

// 发给房间的所有成员（按用户名匹配；DM 和私有群只有成员收得到）。
export function toRoom(room, event) {
  // 公开频道所有人都看得到，事件发给每个连接。
  if (room?.type === 'c') return toAll(event)
  const members = new Set(room?.usernames ?? [])
  for (const client of clients) {
    if (members.has(client.user.username)) deliver(client, event)
  }
}

export function toUsers(usernames, event) {
  const members = new Set(usernames ?? [])
  for (const client of clients) {
    if (members.has(client.user.username)) deliver(client, event)
  }
}

export function toAll(event) {
  for (const client of clients) deliver(client, event)
}

export function connectedCount() {
  return clients.size
}
