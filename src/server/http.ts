// HTTP 接口与实时推送：认证、房间、消息、讨论串、表情回应、文件、用户、状态与设置。
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { store, loadMongo, mongoLoadError } from './store.js'
import { settings, saveSettings, FILES_DIR } from './config.js'
import { newId, newToken, hashPassword, verifyPassword } from './crypto.js'
import { addClient, toRoom, toUsers, toAll, connectedCount } from './realtime.js'

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })

const fail = (message, status = 400) => json({ error: message }, status)

async function body(request) {
  try {
    return await request.json()
  } catch {
    return {}
  }
}

const now = () => new Date().toISOString()

// ---- 用户与房间 ----

function publicUser(user) {
  return {
    id: user._id,
    username: user.username,
    name: user.name || user.username,
    email: user.email || '',
    role: user.role || 'user',
    active: user.active !== false,
    createdAt: user.createdAt,
  }
}

function publicRoom(room, extra = {}) {
  return {
    id: room._id,
    name: room.name,
    type: room.type,
    topic: room.topic || '',
    usernames: room.usernames ?? [],
    members: room.members ?? [],
    createdAt: room.createdAt,
    createdBy: room.createdBy ?? '',
    ...extra,
  }
}

export async function userByToken(token) {
  if (!token) return null
  const session = await store.collection('sessions').findOne({ token })
  if (!session) return null
  const user = await store.collection('users').findOne({ _id: session.userId })
  if (!user || user.active === false) return null
  return user
}

// 浏览器发的 WebSocket 和 <img> 带不了请求头，所以这些请求的 token 走查询参数；接口一律用请求头。
async function authenticate(request, url) {
  const header = request.headers.get('authorization') ?? ''
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : (url?.searchParams.get('token') ?? '')
  return userByToken(token)
}

function isAdmin(user) {
  return user?.role === 'admin'
}

// 房间可见性：公开频道所有人可见；私有群和私信只有成员可见。
function canSee(room, user) {
  if (room.type === 'c') return true
  return (room.usernames ?? []).includes(user.username)
}

async function roomById(id, user) {
  const room = await store.collection('rooms').findOne({ _id: id })
  if (!room) return null
  if (!canSee(room, user)) return null
  return room
}

function cleanName(value) {
  return String(value ?? '').trim().slice(0, 60)
}

// ---- 路由 ----
const routes = [
  // 启动信息：应用有没有建过管理员，页面据此决定显示「首次设置」还是登录。
  ['GET', '/api/info', async () => {
    const users = await store.collection('users').count({})
    return json({
      needsSetup: users === 0,
      serverName: settings.serverName,
      store: store.kind,
      storeReason: store.kind === 'mongo' ? '' : store.reason,
      // 本地文件存储里还没有数据时，后台会继续重试连 MongoDB，连上就自动切过去。
      autoRetry: store.kind !== 'mongo' && (await store.isEmpty()),
    })
  }],

  // 首次建管理员：一个用户都没有时才能建。
  ['POST', '/api/setup/admin', async (request) => {
    const count = await store.collection('users').count({})
    if (count > 0) return fail('管理员已经存在，不能再建', 409)
    const input = await body(request)
    const username = cleanName(input.username).toLowerCase()
    const password = String(input.password ?? '')
    const name = cleanName(input.name) || username
    if (!username) return fail('请填写用户名')
    if (!/^[a-z0-9_.-]{3,32}$/.test(username)) return fail('用户名用 3–32 位小写字母、数字、_ . -')
    if (password.length < 6) return fail('密码至少 6 位')
    const user = {
      _id: newId(),
      username,
      name,
      email: cleanName(input.email).toLowerCase() || undefined,
      passwordHash: hashPassword(password),
      role: 'admin',
      active: true,
      createdAt: now(),
    }
    await store.collection('users').insert(user)
    const token = await createSession(user)
    return json({ token, user: publicUser(user) }, 201)
  }],

  ['POST', '/api/auth/login', async (request) => {
    const input = await body(request)
    const username = cleanName(input.username).toLowerCase()
    const user = await store.collection('users').findOne({ username })
    if (!user || !verifyPassword(String(input.password ?? ''), user.passwordHash)) {
      return fail('用户名或密码不对', 401)
    }
    if (user.active === false) return fail('这个账号已被停用', 403)
    const token = await createSession(user)
    return json({ token, user: publicUser(user) })
  }],

  ['POST', '/api/auth/logout', async (request) => {
    const header = request.headers.get('authorization') ?? ''
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
    if (token) await store.collection('sessions').remove({ token })
    return json({ ok: true })
  }],

  ['GET', '/api/auth/me', async (request) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    return json({ user: publicUser(user), serverName: settings.serverName })
  }],

  // ---- 用户 ----
  ['GET', '/api/users', async (request) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const all = await store.collection('users').find({}, { sort: { createdAt: 1 } })
    // 所有人能看到用户名（用来发起私信），邮箱和角色只有管理员能看到。
    const users = all.map((u) => (isAdmin(user) ? publicUser(u) : { id: u._id, username: u.username, name: u.name || u.username }))
    return json({ users })
  }],

  ['POST', '/api/users', async (request) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    if (!isAdmin(user)) return fail('只有管理员能创建用户', 403)
    const input = await body(request)
    const username = cleanName(input.username).toLowerCase()
    const password = String(input.password ?? '')
    const name = cleanName(input.name) || username
    const email = cleanName(input.email).toLowerCase() || undefined
    if (!username) return fail('请填写用户名')
    if (!/^[a-z0-9_.-]{3,32}$/.test(username)) return fail('用户名用 3–32 位小写字母、数字、_ . -')
    if (password.length < 6) return fail('密码至少 6 位')
    if (await store.collection('users').findOne({ username })) return fail('这个用户名已经有了', 409)
    const created = {
      _id: newId(),
      username,
      name,
      email,
      passwordHash: hashPassword(password),
      role: input.role === 'admin' ? 'admin' : 'user',
      active: true,
      createdAt: now(),
    }
    await store.collection('users').insert(created)
    const shown = publicUser(created)
    toAll({ type: 'user.created', user: shown })
    return json({ user: shown }, 201)
  }],

  ['PUT', '/api/users/:id', async (request, params) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    if (!isAdmin(user)) return fail('只有管理员能改用户', 403)
    const target = await store.collection('users').findOne({ _id: params.id })
    if (!target) return fail('用户不存在', 404)
    const input = await body(request)
    const patch = {}
    if (typeof input.name === 'string') patch.name = input.name.trim()
    // 空字符串会让 MongoDB 的 email 唯一索引冲突，所以没填就不改。
    if (typeof input.email === 'string' && input.email.trim()) patch.email = input.email.trim().toLowerCase()
    if (typeof input.active === 'boolean') patch.active = input.active
    if (input.role === 'admin' || input.role === 'user') patch.role = input.role
    if (typeof input.password === 'string' && input.password.length >= 6) {
      patch.passwordHash = hashPassword(input.password)
    }
    await store.collection('users').update({ _id: params.id }, { $set: patch })
    if (patch.active === false) await store.collection('sessions').remove({ userId: params.id })
    const updated = await store.collection('users').findOne({ _id: params.id })
    const shown = publicUser(updated)
    toAll({ type: 'user.updated', user: shown })
    return json({ user: shown })
  }],

  ['DELETE', '/api/users/:id', async (request, params) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    if (!isAdmin(user)) return fail('只有管理员能删用户', 403)
    if (params.id === user._id) return fail('不能删掉自己')
    await store.collection('users').remove({ _id: params.id })
    await store.collection('sessions').remove({ userId: params.id })
    return json({ ok: true })
  }],

  // ---- 房间 ----
  ['GET', '/api/rooms', async (request) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const all = await store.collection('rooms').find({}, { sort: { createdAt: 1 } })
    const rooms = all.filter((room) => canSee(room, user)).map((room) => publicRoom(room))
    return json({ rooms })
  }],

  ['POST', '/api/rooms', async (request) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const input = await body(request)
    const type = ['c', 'p', 'd'].includes(input.type) ? input.type : 'c'
    const name = cleanName(input.name)
    if (type === 'c') {
      if (!name) return fail('请填写频道名')
      if (!/^[\w一-龥 .-]{1,60}$/.test(name)) return fail('频道名只能用文字、空格、_ . -')
      if (await store.collection('rooms').findOne({ name, type: 'c' })) return fail('这个频道已经有了', 409)
      const room = {
        _id: newId(),
        name,
        type: 'c',
        topic: cleanName(input.topic),
        usernames: [],
        members: [],
        createdAt: now(),
        createdBy: user.username,
      }
      await store.collection('rooms').insert(room)
      const shown = publicRoom(room)
      toAll({ type: 'room.created', room: shown })
      return json({ room: shown }, 201)
    }
    if (type === 'p') {
      const members = Array.isArray(input.usernames) ? input.usernames.map(String) : []
      const usernames = [...new Set([user.username, ...members])]
      const room = {
        _id: newId(),
        name: name || usernames.slice(0, 2).join(' & '),
        type: 'p',
        topic: cleanName(input.topic),
        usernames,
        members,
        createdAt: now(),
        createdBy: user.username,
      }
      await store.collection('rooms').insert(room)
      const shown = publicRoom(room)
      toUsers(usernames, { type: 'room.created', room: shown })
      return json({ room: shown }, 201)
    }
    // 私信：两个人共用同一个房间 id，两人各自的会话里都看得到。
    const other = cleanName(input.username).toLowerCase()
    if (!other) return fail('请填写对方的用户名')
    if (other === user.username) return fail('不能给自己发私信')
    if (!(await store.collection('users').findOne({ username: other }))) return fail('没有这个用户', 404)
    const pair = [user.username, other].sort()
    const dmKey = pair.join('|')
    let room = await store.collection('rooms').findOne({ dmKey })
    if (!room) {
      room = {
        _id: newId(),
        dmKey,
        name: pair.join(' & '),
        type: 'd',
        topic: '',
        usernames: pair,
        members: [],
        createdAt: now(),
        createdBy: user.username,
      }
      await store.collection('rooms').insert(room)
    }
    const shown = publicRoom(room)
    toUsers(pair, { type: 'room.created', room: shown })
    return json({ room: shown }, 201)
  }],

  ['PUT', '/api/rooms/:id', async (request, params) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const room = await store.collection('rooms').findOne({ _id: params.id })
    if (!room) return fail('房间不存在', 404)
    if (!canSee(room, user)) return fail('没有权限', 403)
    const input = await body(request)
    const patch = {}
    if (typeof input.topic === 'string') patch.topic = input.topic.slice(0, 200)
    if (room.type === 'p' && Array.isArray(input.usernames)) {
      const usernames = [...new Set([...new Set(input.usernames.map(String)), room.createdBy])]
      patch.usernames = usernames
    }
    await store.collection('rooms').update({ _id: params.id }, { $set: patch })
    const updated = await store.collection('rooms').findOne({ _id: params.id })
    const shown = publicRoom(updated)
    toRoom(updated, { type: 'room.updated', room: shown })
    return json({ room: shown })
  }],

  // ---- 消息 ----
  ['GET', '/api/rooms/:id/messages', async (request, params) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const room = await roomById(params.id, user)
    if (!room) return fail('房间不存在', 404)
    const messages = await store.collection('messages').find(
      { rid: params.id, threadId: null },
      { sort: { ts: 1 }, limit: 300 },
    )
    return json({ room: publicRoom(room), messages: await decorate(messages, params.id) })
  }],

  ['POST', '/api/rooms/:id/messages', async (request, params) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const room = await roomById(params.id, user)
    if (!room) return fail('房间不存在', 404)
    const input = await body(request)
    const text = String(input.text ?? '').trim()
    const ids = Array.isArray(input.attachments) ? input.attachments.slice(0, 10).map(String) : []
    const attachments = await claimAttachments(params.id, ids)
    if (!text && !attachments.length) return fail('消息是空的')
    const message = {
      _id: newId(),
      rid: params.id,
      threadId: null,
      text: text.slice(0, 4000),
      u: { username: user.username, name: user.name || user.username },
      attachments,
      ts: now(),
    }
    await store.collection('messages').insert(message)
    for (const file of attachments) {
      await store.collection('files').update({ _id: file.id }, { $set: { messageId: message._id } })
    }
    const shown = { ...message, reactions: [], replyCount: 0 }
    toRoom(room, { type: 'message', rid: params.id, message: shown })
    return json({ message: shown }, 201)
  }],

  // 讨论串：在某条消息下面回一条。
  ['POST', '/api/messages/:id/replies', async (request, params) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const parent = await store.collection('messages').findOne({ _id: params.id })
    if (!parent) return fail('消息不存在', 404)
    const room = await roomById(parent.rid, user)
    if (!room) return fail('房间不存在', 404)
    const input = await body(request)
    const text = String(input.text ?? '').trim()
    if (!text) return fail('回复是空的')
    const reply = {
      _id: newId(),
      rid: parent.rid,
      threadId: parent._id,
      text: text.slice(0, 4000),
      u: { username: user.username, name: user.name || user.username },
      attachments: [],
      ts: now(),
    }
    await store.collection('messages').insert(reply)
    const shown = { ...reply, reactions: [], replyCount: 0 }
    toRoom(room, { type: 'reply', rid: parent.rid, parentId: parent._id, message: shown })
    return json({ message: shown }, 201)
  }],

  ['GET', '/api/messages/:id/replies', async (request, params) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const parent = await store.collection('messages').findOne({ _id: params.id })
    if (!parent) return fail('消息不存在', 404)
    const room = await roomById(parent.rid, user)
    if (!room) return fail('房间不存在', 404)
    const replies = await store.collection('messages').find(
      { rid: parent.rid, threadId: parent._id },
      { sort: { ts: 1 }, limit: 200 },
    )
    return json({ parent: await decorate([parent], parent.rid).then((rows) => rows[0]), replies: await decorate(replies, parent.rid) })
  }],

  // 表情回应：同一个人对同一条消息加同一个表情就是取消。
  ['POST', '/api/messages/:id/reactions', async (request, params) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const parent = await store.collection('messages').findOne({ _id: params.id })
    if (!parent) return fail('消息不存在', 404)
    const room = await roomById(parent.rid, user)
    if (!room) return fail('房间不存在', 404)
    const input = await body(request)
    const emoji = String(input.emoji ?? '').trim().slice(0, 8)
    if (!emoji) return fail('请给出表情')
    const reactions = store.collection('reactions')
    const existing = await reactions.findOne({ messageId: parent._id, username: user.username, emoji })
    if (existing) {
      await reactions.remove({ _id: existing._id })
    } else {
      await reactions.insert({
        _id: newId(),
        messageId: parent._id,
        rid: parent.rid,
        username: user.username,
        emoji,
        ts: now(),
      })
    }
    const all = await reactions.find({ messageId: parent._id })
    const summary = summarizeReactions(all)
    toRoom(room, { type: 'reaction', rid: parent.rid, messageId: parent._id, reactions: summary })
    return json({ reactions: summary })
  }],

  // ---- 文件 ----
  // 上传：页面把文件内容直接 POST 过来，名字放在 x-file-name（base64）。
  // 这里只存文件；随后发消息时把文件 id 放进 attachments，文件才挂到消息上。
  ['POST', '/api/rooms/:id/files', async (request, params) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const room = await roomById(params.id, user)
    if (!room) return fail('房间不存在', 404)
    const encoded = request.headers.get('x-file-name') ?? ''
    let name = 'file'
    try {
      name = decodeURIComponent(escape(atob(encoded))) || 'file'
    } catch {
      name = 'file'
    }
    const type = request.headers.get('content-type') || 'application/octet-stream'
    const bytes = new Uint8Array(await request.arrayBuffer())
    if (!bytes.length) return fail('文件是空的')
    if (bytes.length > 32 * 1024 * 1024) return fail('文件太大（上限 32 MB）')
    const id = newId()
    mkdirSync(FILES_DIR, { recursive: true })
    writeFileSync(join(FILES_DIR, id), bytes)
    const file = {
      _id: id,
      rid: params.id,
      name,
      type,
      size: bytes.length,
      u: { username: user.username, name: user.name || user.username },
      ts: now(),
    }
    await store.collection('files').insert(file)
    return json({ file: { id: file._id, name: file.name, type: file.type, size: file.size, u: file.u, ts: file.ts } }, 201)
  }],

  ['GET', '/api/rooms/:id/files', async (request, params) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const room = await roomById(params.id, user)
    if (!room) return fail('房间不存在', 404)
    const files = await store.collection('files').find({ rid: params.id }, { sort: { ts: -1 }, limit: 100 })
    return json({
      files: files.map((f) => ({ id: f._id, name: f.name, type: f.type, size: f.size, u: f.u, ts: f.ts })),
    })
  }],

  // 下载：返回文件内容，名字放在 content-disposition 里。
  ['GET', '/api/files/:id', async (request, params, url) => {
    // 图片附件用 <img> 直接加载，带不了请求头，所以这里也认查询参数里的 token。
    const user = await authenticate(request, url)
    if (!user) return fail('未登录', 401)
    const file = await store.collection('files').findOne({ _id: params.id })
    if (!file) return fail('文件不存在', 404)
    const room = await store.collection('rooms').findOne({ _id: file.rid })
    if (!room || !canSee(room, user)) return fail('没有权限', 403)
    const path = join(FILES_DIR, file._id)
    if (!existsSync(path)) return fail('文件内容丢失了', 404)
    const bytes = readFileSync(path)
    const safe = encodeURIComponent(file.name)
    return new Response(bytes, {
      headers: {
        'content-type': file.type || 'application/octet-stream',
        'content-length': String(bytes.length),
        'content-disposition': `attachment; filename*=UTF-8''${safe}`,
      },
    })
  }],

  // ---- 状态与设置 ----
  ['GET', '/api/status', async (request) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const status = await store.status()
    return json({
      // 本地文件存储里还没有数据时，后台会继续重试连 MongoDB，连上就自动切过去。
      store: { ...status, autoRetry: status.kind !== 'mongo' && (await store.isEmpty()) },
      realtime: { clients: connectedCount(), transport: 'WebSocket + SSE' },
      serverName: settings.serverName,
      startedAt: STARTED_AT,
    })
  }],

  ['GET', '/api/settings', async (request) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    return json({
      settings: {
        mongoUrl: settings.mongoUrl,
        mongoDb: settings.mongoDb,
        serverName: settings.serverName,
      },
    })
  }],

  ['PUT', '/api/settings', async (request) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    if (!isAdmin(user)) return fail('只有管理员能改设置', 403)
    const input = await body(request)
    const patch = {}
    if (typeof input.mongoUrl === 'string' && input.mongoUrl.trim()) patch.mongoUrl = input.mongoUrl.trim()
    if (typeof input.mongoDb === 'string' && input.mongoDb.trim()) patch.mongoDb = input.mongoDb.trim()
    if (typeof input.serverName === 'string' && input.serverName.trim()) patch.serverName = input.serverName.trim()
    saveSettings(patch)
    const kind = await store.reconnect()
    return json({ settings: { ...settings }, store: kind })
  }],

  ['POST', '/api/settings/test', async (request) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const input = await body(request)
    const url = String(input.mongoUrl ?? settings.mongoUrl).trim()
    const driver = await loadMongo()
    if (!driver) return json({ ok: false, message: `mongodb 驱动加载失败（${mongoLoadError()}）` })
    const client = new driver.MongoClient(url, { serverSelectionTimeoutMS: 2000, connectTimeoutMS: 2000, ignoreUndefined: true })
    try {
      await client.connect()
      await client.db(String(input.mongoDb ?? settings.mongoDb)).command({ ping: 1 })
      return json({ ok: true, message: '连接成功' })
    } catch (error) {
      return json({ ok: false, message: String(error?.message || error).split('\n')[0] })
    } finally {
      await client.close().catch(() => {})
    }
  }],
]

const STARTED_AT = now()

async function createSession(user) {
  const token = newToken()
  await store.collection('sessions').insert({
    _id: newId(),
    token,
    userId: user._id,
    createdAt: now(),
  })
  return token
}

// 把表情回应汇总成 [{ emoji, usernames, count }]。
function summarizeReactions(rows) {
  const map = new Map()
  for (const row of rows) {
    if (!map.has(row.emoji)) map.set(row.emoji, [])
    map.get(row.emoji).push(row.username)
  }
  return [...map.entries()].map(([emoji, usernames]) => ({ emoji, usernames, count: usernames.length }))
}

// 给消息补上表情回应和回复数，前端直接用。
async function decorate(messages, rid) {
  if (!messages.length) return messages
  const ids = messages.map((message) => message._id)
  const reactions = await store.collection('reactions').find({ messageId: { $in: ids } })
  const replies = await store.collection('messages').find({ rid, threadId: { $ne: null } })
  const byMessage = new Map()
  for (const row of reactions) {
    if (!byMessage.has(row.messageId)) byMessage.set(row.messageId, [])
    byMessage.get(row.messageId).push(row)
  }
  const replyCount = new Map()
  for (const row of replies) replyCount.set(row.threadId, (replyCount.get(row.threadId) ?? 0) + 1)
  return messages.map((message) => ({
    ...message,
    reactions: summarizeReactions(byMessage.get(message._id) ?? []),
    replyCount: replyCount.get(message._id) ?? 0,
  }))
}

// 认领附件：只接受同房间、还没挂到消息上的文件。
async function claimAttachments(rid, ids) {
  const files = store.collection('files')
  const claimed = []
  for (const id of ids) {
    const file = await files.findOne({ _id: id, rid })
    if (!file || file.messageId) continue
    claimed.push({ id: file._id, name: file.name, type: file.type, size: file.size })
  }
  return claimed
}

function match(method, pathname) {
  for (const [routeMethod, pattern, handler] of routes) {
    if (routeMethod !== method) continue
    if (pattern === pathname) return { handler, params: {} }
    const wanted = pattern.split('/')
    const got = pathname.split('/')
    if (wanted.length !== got.length) continue
    const params = {}
    let ok = true
    for (let i = 0; i < wanted.length; i++) {
      if (wanted[i].startsWith(':')) params[wanted[i].slice(1)] = decodeURIComponent(got[i])
      else if (wanted[i] !== got[i]) {
        ok = false
        break
      }
    }
    if (ok) return { handler, params }
  }
  return null
}

export async function handleRequest(request) {
  const url = new URL(request.url)
  const pathname = url.pathname

  // SSE：WebSocket 连不上时的备用实时通道。
  if (pathname === '/api/events') {
    const user = await authenticate(request, url)
    if (!user) return fail('未登录', 401)
    const encoder = new TextEncoder()
    let remove = () => {}
    let heartbeat = null
    const stream = new ReadableStream({
      start(controller) {
        const send = (payload) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
        remove = addClient(user, send)
        heartbeat = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(': ping\n\n'))
          } catch {}
        }, 15_000)
        request.signal?.addEventListener('abort', () => {
          clearInterval(heartbeat)
          remove()
          try {
            controller.close()
          } catch {}
        })
      },
      cancel() {
        clearInterval(heartbeat)
        remove()
      },
    })
    return new Response(stream, {
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' },
    })
  }

  if (pathname.startsWith('/api/')) {
    const found = match(request.method, pathname)
    if (!found) return fail('接口不存在', 404)
    try {
      return await found.handler(request, found.params, url)
    } catch (error) {
      console.error(`[api] ${request.method} ${pathname}:`, error)
      return fail(String(error?.message || error).split('\n')[0], 500)
    }
  }

  // 页面和静态文件由运行时从应用包里提供，不会走到后端。
  return undefined
}
