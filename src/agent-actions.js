// 总管 AI 的入口：acde.config.jsonc 里声明的每个动作，都在这里注册处理函数。
// 动作走同一套后端接口，所以 AI 做的和人在界面上做的等价。
import { actions } from 'acde:actions'
import { api, setToken, getToken } from './api.js'

let current = null // 当前登录用户（动作之间共享，不依赖页面是否已渲染）

function fail(code, message) {
  return { error: { code, message } }
}

function needUser() {
  if (!current) return fail('unauthenticated', '还没有登录，先调用 setup-admin 或 login')
  return null
}

// 动作里按名字找房间：房间名或私信对方的用户名。
async function pickRoom(args) {
  const rooms = (await api.rooms()).rooms ?? []
  if (args.roomId) return rooms.find((room) => room.id === args.roomId) ?? null
  const wanted = String(args.room ?? '').trim().toLowerCase().replace(/^[#@]/, '')
  if (!wanted) return rooms.length === 1 ? rooms[0] : null
  const match = (room) =>
    room.name.toLowerCase() === wanted ||
    (room.type === 'd' && room.usernames.some((name) => name.toLowerCase() === wanted))
  return rooms.find(match) ?? null
}

function pickMessage(messages, args) {
  if (args.messageId) return messages.find((message) => message._id === args.messageId) ?? null
  const wanted = String(args.text ?? '').trim()
  if (!wanted) return messages.length === 1 ? messages[0] : null
  const matches = messages.filter((message) => message.text.includes(wanted))
  return matches.length === 1 ? matches[0] : null
}

function brief(message) {
  return {
    id: message._id,
    from: message.u?.username,
    text: message.text,
    attachments: (message.attachments ?? []).map((file) => ({ id: file.id, name: file.name, size: file.size })),
    reactions: message.reactions ?? [],
    replyCount: message.replyCount ?? 0,
    ts: message.ts,
  }
}

const handlers = {
  async 'setup-admin'(args) {
    const answer = await api.setupAdmin({
      username: String(args.username ?? ''),
      password: String(args.password ?? ''),
      name: String(args.name ?? ''),
      email: String(args.email ?? ''),
    })
    setToken(answer.token)
    current = answer.user
    return { ok: true, output: { user: answer.user } }
  },

  async login(args) {
    const answer = await api.login({ username: String(args.username ?? ''), password: String(args.password ?? '') })
    setToken(answer.token)
    current = answer.user
    return { ok: true, output: { user: answer.user } }
  },

  async logout() {
    await api.logout()
    setToken('')
    current = null
    return { ok: true, output: { loggedOut: true } }
  },

  async 'list-rooms'() {
    const denied = needUser()
    if (denied) return denied
    const rooms = (await api.rooms()).rooms ?? []
    return {
      ok: true,
      output: {
        rooms: rooms.map((room) => ({
          id: room.id,
          name: room.type === 'd' ? room.usernames.find((name) => name !== current.username) : room.name,
          type: { c: 'channel', p: 'group', d: 'direct' }[room.type],
          topic: room.topic,
        })),
      },
    }
  },

  async 'create-channel'(args) {
    const denied = needUser()
    if (denied) return denied
    const answer = await api.createRoom({
      type: 'c',
      name: String(args.name ?? ''),
      topic: String(args.topic ?? ''),
    })
    return { ok: true, output: { room: { id: answer.room.id, name: answer.room.name, topic: answer.room.topic } } }
  },

  async 'start-direct-message'(args) {
    const denied = needUser()
    if (denied) return denied
    const answer = await api.createRoom({ type: 'd', username: String(args.username ?? '') })
    return { ok: true, output: { room: { id: answer.room.id, with: answer.room.usernames.find((name) => name !== current.username) } } }
  },

  async 'send-message'(args) {
    const denied = needUser()
    if (denied) return denied
    const room = await pickRoom(args)
    if (!room) return fail('not_found', '找不到房间：给出 room（频道名或对方用户名）或 roomId')
    const answer = await api.sendMessage(room.id, { text: String(args.text ?? '') })
    return { ok: true, output: { room: room.name, message: brief(answer.message) } }
  },

  async 'read-messages'(args) {
    const denied = needUser()
    if (denied) return denied
    const room = await pickRoom(args)
    if (!room) return fail('not_found', '找不到房间：给出 room（频道名或对方用户名）或 roomId')
    const messages = (await api.messages(room.id)).messages ?? []
    const limit = Math.min(Math.max(Number(args.limit) || 50, 1), 300)
    const picked = messages.slice(-limit)
    return { ok: true, output: { room: room.name, messages: picked.map(brief) } }
  },

  async 'reply-in-thread'(args) {
    const denied = needUser()
    if (denied) return denied
    const room = await pickRoom(args)
    if (!room) return fail('not_found', '找不到房间：给出 room（频道名或对方用户名）或 roomId')
    const messages = (await api.messages(room.id)).messages ?? []
    const parent = pickMessage(messages, args)
    if (!parent) return fail('not_found', '找不到要回复的消息：给出唯一的 text 片段或 messageId')
    const answer = await api.reply(parent._id, { text: String(args.reply ?? '') })
    return { ok: true, output: { parent: brief(parent), reply: brief(answer.message) } }
  },

  async 'read-thread'(args) {
    const denied = needUser()
    if (denied) return denied
    const room = await pickRoom(args)
    if (!room) return fail('not_found', '找不到房间：给出 room（频道名或对方用户名）或 roomId')
    const messages = (await api.messages(room.id)).messages ?? []
    const parent = pickMessage(messages, args)
    if (!parent) return fail('not_found', '找不到消息：给出唯一的 text 片段或 messageId')
    const answer = await api.replies(parent._id)
    return { ok: true, output: { parent: brief(answer.parent), replies: (answer.replies ?? []).map(brief) } }
  },

  async 'toggle-reaction'(args) {
    const denied = needUser()
    if (denied) return denied
    const room = await pickRoom(args)
    if (!room) return fail('not_found', '找不到房间：给出 room（频道名或对方用户名）或 roomId')
    const messages = (await api.messages(room.id)).messages ?? []
    const message = pickMessage(messages, args)
    if (!message) return fail('not_found', '找不到消息：给出唯一的 text 片段或 messageId')
    const answer = await api.react(message._id, String(args.emoji ?? '👍'))
    return { ok: true, output: { messageId: message._id, reactions: answer.reactions } }
  },

  async 'list-users'() {
    const denied = needUser()
    if (denied) return denied
    const users = (await api.users()).users ?? []
    return { ok: true, output: { users } }
  },

  async 'create-user'(args) {
    const denied = needUser()
    if (denied) return denied
    const answer = await api.createUser({
      username: String(args.username ?? ''),
      password: String(args.password ?? ''),
      name: String(args.name ?? ''),
      email: String(args.email ?? ''),
      role: args.role === 'admin' ? 'admin' : 'user',
    })
    return { ok: true, output: { user: answer.user } }
  },

  async status() {
    const denied = needUser()
    if (denied) return denied
    const answer = await api.status()
    return { ok: true, output: { store: answer.store, realtime: answer.realtime, serverName: answer.serverName } }
  },
}

const registered = new Map()

// 页面一加载就注册：登录页上也能调用 setup-admin / login。
// 处理函数不依赖界面是否渲染，所以 AI 只调动作也能完成整套流程。
export function installActions(onAuthChange) {
  if (!actions) return
  for (const [name, handler] of Object.entries(handlers)) {
    if (registered.has(name)) continue
    const off = actions.handle(name, async (args) => {
      try {
        const result = await handler(args ?? {})
        if (result?.ok && ['setup-admin', 'login', 'logout'].includes(name)) await onAuthChange?.(current)
        return result
      } catch (error) {
        return fail('failed', String(error?.message || error).split('\n')[0])
      }
    })
    registered.set(name, off)
  }
}

export function setCurrentUser(user) {
  current = user
  // 页面重新加载后，动作里的会话要跟页面一致。
  if (!user && getToken()) current = null
}
