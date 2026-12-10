// 聊天主界面：左侧房间列表，中间消息，右侧讨论串。
// 全部用原生语义元素（button / form / ul / li / dialog），总管 AI 靠角色和名字就能操作。
import { api, fileUrl, getToken } from './api.js'
import { startRealtime, stopRealtime } from './realtime.js'
import { el, toast, formatTime, formatSize, field, empty } from './dom.js'
import { t } from './strings.js'
import { saveToDownloads } from './files.js'

const EMOJIS = ['👍', '❤️', '😄', '🎉', '👀', '🚀']

const state = {
  user: null,
  serverName: 'Rocket.Chat',
  info: null,
  rooms: [],
  users: [],
  roomId: '',
  messages: [],
  thread: null, // 当前打开的讨论串的父消息
  replies: [],
  pending: [], // 已上传、还没发送的附件
  live: false,
  view: 'chat', // chat | admin
}

let root = null
let roomListEl = null
let liveEl = null
let noticeEl = null
let titleEl = null
let topicEl = null
let messageListEl = null
let pendingEl = null
let sendButton = null
let messageInput = null
let fileInput = null
let threadPanel = null
let adminEl = null
let chatEl = null

export { state }

// ---- 房间 ----

function roomLabel(room) {
  if (room.type === 'd') return room.usernames.find((name) => name !== state.user.username) || room.name
  return room.name
}

function roomAria(room) {
  return room.type === 'd' ? t('room.dm.label', { username: roomLabel(room) }) : t('room.channel.label', { name: room.name })
}

function visibleRooms(type) {
  return state.rooms.filter((room) => room.type === type)
}

function renderRooms() {
  if (!roomListEl) return
  const section = (label, type) => {
    const rooms = visibleRooms(type)
    const items = rooms.map((room) => {
      const active = room.id === state.roomId
      const button = el(
        'button',
        {
          type: 'button',
          class: `room${active ? ' active' : ''}`,
          'aria-current': active ? 'true' : undefined,
          'aria-label': roomAria(room),
          onclick: () => openRoom(room.id),
        },
        el('span', { class: 'room-mark', 'aria-hidden': 'true' }, type === 'd' ? '@' : '#'),
        el('span', { class: 'room-name' }, roomLabel(room)),
      )
      return el('li', { key: room.id }, button)
    })
    return el(
      'section',
      { class: 'room-group' },
      el('h2', {}, label),
      rooms.length ? el('ul', {}, ...items) : el('p', { class: 'hint' }, type === 'd' ? t('room.dm.none') : ''),
    )
  }
  roomListEl.replaceChildren(section(t('nav.channels'), 'c'), section(t('nav.dms'), 'd'))
}

function upsertRoom(room) {
  const index = state.rooms.findIndex((item) => item.id === room.id)
  if (index >= 0) state.rooms[index] = room
  else state.rooms.push(room)
  renderRooms()
}

// ---- 消息 ----

function scrollToEnd() {
  if (messageListEl) messageListEl.scrollTop = messageListEl.scrollHeight
}

function reactionButton(message, reaction) {
  const mine = reaction.usernames.includes(state.user.username)
  return el(
    'button',
    {
      type: 'button',
      class: `chip${mine ? ' mine' : ''}`,
      'aria-pressed': mine ? 'true' : 'false',
      'aria-label': t('chat.reactCount', { emoji: reaction.emoji, count: reaction.count }),
      title: reaction.usernames.join(', '),
      onclick: () => toggleReaction(message._id, reaction.emoji),
    },
    `${reaction.emoji} ${reaction.count}`,
  )
}

function attachmentNode(attachment) {
  const isImage = String(attachment.type || '').startsWith('image/')
  const link = el(
    'button',
    {
      type: 'button',
      class: 'link',
      'aria-label': t('chat.download', { name: attachment.name }),
      onclick: () => download(attachment),
    },
    `${attachment.name} (${formatSize(attachment.size)}) · ${t('chat.download.short')}`,
  )
  if (isImage) {
    return el(
      'figure',
      { class: 'attachment' },
      el('img', { src: fileUrl(attachment.id), alt: attachment.name, loading: 'lazy' }),
      el('figcaption', {}, link),
    )
  }
  return el('div', { class: 'attachment' }, link)
}

function messageNode(message, { inThread = false } = {}) {
  const reactions = message.reactions ?? []
  const addReaction = el(
    'button',
    {
      type: 'button',
      class: 'link',
      'aria-label': t('chat.addReaction'),
      'aria-haspopup': 'dialog',
      onclick: () => pickReaction(message._id),
    },
    '☺+',
  )
  const replyButton = inThread
    ? null
    : el(
        'button',
        { type: 'button', class: 'link', onclick: () => openThread(message._id) },
        message.replyCount ? t('chat.replies', { count: message.replyCount }) : t('chat.reply'),
      )
  return el(
    'li',
    { class: 'message', 'data-id': message._id },
    el(
      'div',
      { class: 'message-head' },
      el('strong', { class: 'author' }, message.u?.name || message.u?.username || ''),
      el('time', { datetime: message.ts }, formatTime(message.ts)),
    ),
    message.text ? el('p', { class: 'message-text' }, message.text) : null,
    ...(message.attachments ?? []).map(attachmentNode),
    el(
      'div',
      { class: 'message-foot' },
      ...reactions.map((reaction) => reactionButton(message, reaction)),
      addReaction,
      replyButton,
    ),
  )
}

function renderMessages() {
  if (!messageListEl) return
  if (!state.roomId) {
    messageListEl.replaceChildren(el('li', {}, empty(t('chat.noRoom'))))
    return
  }
  if (!state.messages.length) {
    messageListEl.replaceChildren(el('li', {}, empty(t('chat.empty'))))
    return
  }
  messageListEl.replaceChildren(...state.messages.map((message) => messageNode(message)))
  scrollToEnd()
}

function appendMessage(message) {
  if (state.messages.some((item) => item._id === message._id)) return
  state.messages.push(message)
  if (state.messages.length === 1) renderMessages()
  else {
    messageListEl.append(messageNode(message))
    scrollToEnd()
  }
}

function updateReactions(messageId, reactions) {
  const apply = (message) => (message._id === messageId ? { ...message, reactions } : message)
  state.messages = state.messages.map(apply)
  if (state.thread) {
    if (state.thread._id === messageId) state.thread = apply(state.thread)
    state.replies = state.replies.map(apply)
  }
  renderMessages()
  renderThread()
}

// ---- 讨论串 ----

function renderThread() {
  if (!threadPanel) return
  if (!state.thread) {
    threadPanel.hidden = true
    threadPanel.replaceChildren()
    return
  }
  threadPanel.hidden = false
  const input = el('input', {
    type: 'text',
    name: 'reply',
    'aria-label': t('chat.replyText'),
    placeholder: t('chat.replyText'),
    autocomplete: 'off',
  })
  const form = el(
    'form',
    {
      class: 'composer',
      onsubmit: async (event) => {
        event.preventDefault()
        const text = input.value.trim()
        if (!text) return
        try {
          const answer = await api.reply(state.thread._id, { text })
          appendReply(answer.message)
          input.value = ''
          input.focus()
        } catch (error) {
          toast(error.message, 'bad')
        }
      },
    },
    input,
    el('button', { type: 'submit', class: 'primary' }, t('chat.sendReply')),
  )
  threadPanel.replaceChildren(
    el(
      'header',
      { class: 'panel-head' },
      el('h2', {}, t('chat.thread')),
      el('button', { type: 'button', class: 'ghost', onclick: closeThread }, t('chat.closeThread')),
    ),
    el('ul', { class: 'messages', 'aria-label': t('chat.repliesList') }, messageNode(state.thread, { inThread: true })),
    el(
      'ul',
      { class: 'messages replies', 'aria-label': t('chat.repliesList') },
      ...state.replies.map((reply) => messageNode(reply, { inThread: true })),
    ),
    form,
  )
}

function appendReply(reply) {
  if (state.replies.some((item) => item._id === reply._id)) return
  state.replies.push(reply)
  const parent = state.messages.find((item) => item._id === reply.threadId)
  if (parent) parent.replyCount = (parent.replyCount ?? 0) + 1
  renderThread()
  renderMessages()
}

async function openThread(messageId) {
  try {
    const answer = await api.replies(messageId)
    state.thread = answer.parent
    state.replies = answer.replies ?? []
    renderThread()
  } catch (error) {
    toast(error.message, 'bad')
  }
}

function closeThread() {
  state.thread = null
  state.replies = []
  renderThread()
}

// ---- 表情回应 ----

async function toggleReaction(messageId, emoji) {
  try {
    const answer = await api.react(messageId, emoji)
    updateReactions(messageId, answer.reactions ?? [])
  } catch (error) {
    toast(error.message, 'bad')
  }
}

function pickReaction(messageId) {
  const dialog = el(
    'dialog',
    { class: 'picker', 'aria-label': t('chat.pick') },
    el('h2', {}, t('chat.pick')),
    el(
      'div',
      { class: 'picker-grid' },
      ...EMOJIS.map((emoji) =>
        el(
          'button',
          {
            type: 'button',
            'aria-label': t('chat.react', { emoji }),
            onclick: () => {
              dialog.close()
              dialog.remove()
              toggleReaction(messageId, emoji)
            },
          },
          emoji,
        ),
      ),
    ),
    el('button', { type: 'button', class: 'ghost', onclick: () => (dialog.close(), dialog.remove()) }, t('room.cancel')),
  )
  document.body.append(dialog)
  dialog.showModal()
}

// ---- 文件 ----

async function uploadFiles(files) {
  for (const file of files) {
    toast(t('chat.uploading', { name: file.name }), 'good')
    try {
      const answer = await api.uploadFile(state.roomId, file)
      state.pending.push(answer.file)
      renderPending()
    } catch (error) {
      toast(t('chat.uploadFailed', { reason: error.message }), 'bad')
    }
  }
}

function renderPending() {
  if (!pendingEl) return
  pendingEl.hidden = state.pending.length === 0
  pendingEl.replaceChildren(
    el('span', { class: 'hint' }, t('chat.attached')),
    ...state.pending.map((file) =>
      el(
        'span',
        { class: 'chip' },
        file.name,
        el(
          'button',
          {
            type: 'button',
            class: 'link',
            'aria-label': t('chat.removeFile', { name: file.name }),
            onclick: () => {
              state.pending = state.pending.filter((item) => item.id !== file.id)
              renderPending()
            },
          },
          '×',
        ),
      ),
    ),
  )
}

async function download(attachment) {
  try {
    const blob = await api.downloadFile(attachment.id)
    const saved = await saveToDownloads(attachment.name, new Uint8Array(await blob.arrayBuffer()))
    toast(t('chat.saved', { name: saved.name, folder: saved.folder }), 'good')
  } catch (error) {
    toast(t('chat.saveFailed', { reason: error.message }), 'bad')
  }
}

// ---- 发送 ----

async function sendMessage(event) {
  event.preventDefault()
  const text = messageInput.value.trim()
  if (!text && !state.pending.length) return
  sendButton.disabled = true
  try {
    const attachments = state.pending.map((file) => file.id)
    const answer = await api.sendMessage(state.roomId, { text, attachments })
    appendMessage(answer.message)
    messageInput.value = ''
    state.pending = []
    renderPending()
    messageInput.focus()
  } catch (error) {
    toast(error.message, 'bad')
  } finally {
    sendButton.disabled = false
  }
}

// ---- 打开房间 ----

export async function openRoom(roomId) {
  state.roomId = roomId
  state.thread = null
  state.replies = []
  state.pending = []
  renderRooms()
  renderPending()
  renderThread()
  const room = state.rooms.find((item) => item.id === roomId)
  if (titleEl && room) {
    titleEl.textContent = room.type === 'd' ? `@${roomLabel(room)}` : `#${room.name}`
    topicEl.textContent = room.topic || ''
  }
  messageListEl.replaceChildren(el('li', {}, empty(t('common.loading'))))
  try {
    const answer = await api.messages(roomId)
    if (state.roomId !== roomId) return
    state.messages = answer.messages ?? []
    renderMessages()
  } catch (error) {
    messageListEl.replaceChildren(el('li', {}, empty(error.message)))
  }
}

function showChat() {
  state.view = 'chat'
  if (adminEl) adminEl.hidden = true
  if (chatEl) chatEl.hidden = false
}

// 再开一个窗口：同一个应用的两个窗口共用登录状态，连的是同一个后端，
// 所以在一个窗口发消息，另一个窗口不刷新也会收到。
async function openAnotherWindow() {
  try {
    const { open } = await import('acde:open')
    await open('rocketchat')
  } catch (error) {
    toast(error.message, 'bad')
  }
}

async function showAdmin() {
  if (state.user.role !== 'admin') {
    toast(t('admin.forbidden'), 'bad')
    return
  }
  state.view = 'admin'
  if (chatEl) chatEl.hidden = true
  if (adminEl) {
    adminEl.hidden = false
    const { renderAdmin } = await import('./admin.js')
    renderAdmin(adminEl, state, { refreshUsers, refreshStatus, onBack: showChat })
  }
}

// ---- 房间创建 ----

function dialogShell(title, ...content) {
  const dialog = el('dialog', { class: 'form-dialog', 'aria-label': title }, el('h2', {}, title), ...content)
  const close = () => {
    dialog.close()
    dialog.remove()
  }
  dialog.append(el('button', { type: 'button', class: 'ghost', onclick: close }, t('room.cancel')))
  document.body.append(dialog)
  dialog.showModal()
  return { dialog, close }
}

function newChannelDialog() {
  const name = el('input', { type: 'text', name: 'name', required: 'required', maxlength: '60', autocomplete: 'off' })
  const topic = el('input', { type: 'text', name: 'topic', maxlength: '200', autocomplete: 'off' })
  const error = el('p', { class: 'error', role: 'alert' })
  const form = el(
    'form',
    {
      class: 'grid',
      onsubmit: async (event) => {
        event.preventDefault()
        error.textContent = ''
        try {
          const answer = await api.createRoom({ type: 'c', name: name.value.trim(), topic: topic.value.trim() })
          shell.close()
          upsertRoom(answer.room)
          await openRoom(answer.room.id)
        } catch (err) {
          error.textContent = err.message
        }
      },
    },
    field(t('room.name'), name),
    field(t('room.topic'), topic),
    el('button', { type: 'submit', class: 'primary' }, t('room.create')),
    error,
  )
  const shell = dialogShell(t('room.newChannel.title'), form)
  name.focus()
}

function newDmDialog() {
  const username = el('input', { type: 'text', name: 'username', required: 'required', autocomplete: 'off', list: 'dm-users' })
  const list = el(
    'datalist',
    { id: 'dm-users' },
    ...state.users.filter((user) => user.username !== state.user.username).map((user) => el('option', { value: user.username })),
  )
  const error = el('p', { class: 'error', role: 'alert' })
  const form = el(
    'form',
    {
      class: 'grid',
      onsubmit: async (event) => {
        event.preventDefault()
        error.textContent = ''
        try {
          const answer = await api.createRoom({ type: 'd', username: username.value.trim() })
          shell.close()
          upsertRoom(answer.room)
          await openRoom(answer.room.id)
        } catch (err) {
          error.textContent = err.message
        }
      },
    },
    field(t('room.dm.user'), username, t('auth.username.hint')),
    list,
    el('button', { type: 'submit', class: 'primary' }, t('room.dm.start')),
    error,
  )
  const shell = dialogShell(t('room.dm.title'), form)
  username.focus()
}

// ---- 实时事件 ----

function onEvent(event) {
  switch (event.type) {
    case 'message':
      if (event.rid === state.roomId) appendMessage(event.message)
      break
    case 'reply':
      if (event.rid !== state.roomId) break
      if (state.thread && state.thread._id === event.parentId) appendReply(event.message)
      else {
        const parent = state.messages.find((item) => item._id === event.parentId)
        if (parent) {
          parent.replyCount = (parent.replyCount ?? 0) + 1
          renderMessages()
        }
      }
      break
    case 'reaction':
      if (event.rid === state.roomId) updateReactions(event.messageId, event.reactions ?? [])
      break
    case 'room.created':
      upsertRoom(event.room)
      break
    case 'room.updated': {
      upsertRoom(event.room)
      if (event.room.id === state.roomId && titleEl) {
        titleEl.textContent = event.room.type === 'd' ? `@${roomLabel(event.room)}` : `#${event.room.name}`
        topicEl.textContent = event.room.topic || ''
      }
      break
    }
    case 'user.created':
    case 'user.updated':
      refreshUsers()
      break
    default:
  }
}

function setLive(live) {
  state.live = live
  if (!liveEl) return
  liveEl.textContent = live ? t('live.on') : t('live.off')
  liveEl.className = live ? 'hint ok' : 'hint warn'
}

export function connectRealtime() {
  startRealtime(getToken(), { onEvent, onLive: setLive })
}

async function refreshUsers() {
  try {
    const answer = await api.users()
    state.users = answer.users ?? []
  } catch {}
}

async function refreshStatus() {
  try {
    state.info = await api.info()
    renderNotice()
  } catch {}
}

function renderNotice() {
  if (!noticeEl) return
  const info = state.info
  if (!info || info.store === 'mongo') {
    noticeEl.hidden = true
    noticeEl.replaceChildren()
    return
  }
  noticeEl.hidden = false
  noticeEl.replaceChildren(
    el('strong', {}, t('notice.file', { reason: info.storeReason || 'unreachable' })),
    el('span', {}, info.autoRetry ? t('notice.retry') : ''),
    state.user?.role === 'admin' ? el('span', {}, t('notice.admin')) : null,
  )
}

// ---- 骨架 ----

export function renderChat(container, { onLogout }) {
  root = container
  roomListEl = el('div', { class: 'rooms', role: 'group', 'aria-label': t('nav.rooms') })
  liveEl = el('p', { class: 'hint' })
  noticeEl = el('div', { class: 'notice', role: 'status' })
  titleEl = el('h1', { class: 'room-title' })
  topicEl = el('p', { class: 'hint topic' })
  messageListEl = el('ul', { class: 'messages', 'aria-label': t('chat.messages') })
  pendingEl = el('div', { class: 'pending', hidden: 'hidden' })
  messageInput = el('input', {
    type: 'text',
    name: 'message',
    'aria-label': t('chat.message'),
    placeholder: t('chat.message'),
    autocomplete: 'off',
  })
  sendButton = el('button', { type: 'submit', class: 'primary' }, t('chat.send'))
  fileInput = el('input', { type: 'file', multiple: 'multiple', hidden: 'hidden', id: 'chat-file' })
  fileInput.addEventListener('change', () => {
    if (fileInput.files?.length && state.roomId) uploadFiles([...fileInput.files])
    fileInput.value = ''
  })
  threadPanel = el('aside', { class: 'thread', 'aria-label': t('chat.thread'), hidden: 'hidden' })
  adminEl = el('section', { class: 'admin', 'aria-label': t('admin.title'), hidden: 'hidden' })
  chatEl = el('div', { class: 'chat' })

  const side = el(
    'aside',
    { class: 'side' },
    el('div', { class: 'brand' }, el('img', { src: './icon.svg', alt: '' }), el('span', {}, state.serverName)),
    el(
      'div',
      { class: 'side-actions' },
      el('button', { type: 'button', onclick: newChannelDialog }, t('nav.newChannel')),
      el('button', { type: 'button', onclick: newDmDialog }, t('nav.newDm')),
    ),
    roomListEl,
    el(
      'div',
      { class: 'side-foot' },
      liveEl,
      el('p', { class: 'who' }, el('strong', {}, state.user.name || state.user.username), ` · @${state.user.username}`),
      state.user.role === 'admin'
        ? el('button', { type: 'button', class: 'ghost', onclick: showAdmin }, t('nav.admin'))
        : null,
      el('button', { type: 'button', class: 'ghost', onclick: openAnotherWindow }, t('nav.newWindow')),
      el('button', { type: 'button', class: 'ghost', onclick: onLogout }, t('nav.logout')),
    ),
  )

  chatEl.append(
    el('header', { class: 'chat-head' }, titleEl, topicEl),
    messageListEl,
    pendingEl,
    el(
      'form',
      { class: 'composer', onsubmit: sendMessage },
      fileInput,
      el('label', { class: 'attach', for: 'chat-file' }, t('chat.attach')),
      messageInput,
      sendButton,
    ),
  )

  root.replaceChildren(el('div', { class: 'shell' }, side, el('div', { class: 'main' }, noticeEl, chatEl, adminEl), threadPanel))
  renderRooms()
  renderMessages()
  renderNotice()
  setLive(false)
}

export async function loadInitial() {
  await Promise.all([refreshUsers(), refreshStatus()])
  const answer = await api.rooms()
  state.rooms = answer.rooms ?? []
  renderRooms()
  const first = state.rooms.find((room) => room.type === 'c') ?? state.rooms[0]
  if (first) await openRoom(first.id)
  else renderMessages()
}

export function teardownChat() {
  stopRealtime()
  state.rooms = []
  state.messages = []
  state.roomId = ''
  state.thread = null
  state.replies = []
  state.pending = []
  state.live = false
}

export { showChat }
