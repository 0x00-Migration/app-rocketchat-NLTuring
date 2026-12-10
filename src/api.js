// 后端接口的薄封装：统一带 token、统一把错误变成可显示的文字。
const TOKEN_KEY = 'rocketchat.token'

export function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? ''
  } catch {
    return ''
  }
}

export function setToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token)
    else localStorage.removeItem(TOKEN_KEY)
  } catch {}
}

async function request(method, path, body) {
  const token = getToken()
  const response = await fetch(path, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = { error: text }
  }
  if (!response.ok) {
    const error = new Error(data?.error || `Request failed (${response.status})`)
    error.status = response.status
    throw error
  }
  return data
}

export const api = {
  info: () => request('GET', '/api/info'),
  setupAdmin: (payload) => request('POST', '/api/setup/admin', payload),
  login: (payload) => request('POST', '/api/auth/login', payload),
  logout: () => request('POST', '/api/auth/logout'),
  me: () => request('GET', '/api/auth/me'),

  users: () => request('GET', '/api/users'),
  createUser: (payload) => request('POST', '/api/users', payload),
  updateUser: (id, payload) => request('PUT', `/api/users/${encodeURIComponent(id)}`, payload),
  deleteUser: (id) => request('DELETE', `/api/users/${encodeURIComponent(id)}`),

  rooms: () => request('GET', '/api/rooms'),
  createRoom: (payload) => request('POST', '/api/rooms', payload),
  updateRoom: (id, payload) => request('PUT', `/api/rooms/${encodeURIComponent(id)}`, payload),

  messages: (roomId) => request('GET', `/api/rooms/${encodeURIComponent(roomId)}/messages`),
  sendMessage: (roomId, payload) => request('POST', `/api/rooms/${encodeURIComponent(roomId)}/messages`, payload),
  replies: (messageId) => request('GET', `/api/messages/${encodeURIComponent(messageId)}/replies`),
  reply: (messageId, payload) => request('POST', `/api/messages/${encodeURIComponent(messageId)}/replies`, payload),
  react: (messageId, emoji) => request('POST', `/api/messages/${encodeURIComponent(messageId)}/reactions`, { emoji }),

  uploadFile: async (roomId, file) => {
    const token = getToken()
    const response = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/files`, {
      method: 'POST',
      headers: {
        'content-type': file.type || 'application/octet-stream',
        'x-file-name': btoa(unescape(encodeURIComponent(file.name))),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: file,
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data?.error || `Upload failed (${response.status})`)
    return data
  },
  downloadFile: async (fileId) => {
    const token = getToken()
    const response = await fetch(`/api/files/${encodeURIComponent(fileId)}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    })
    if (!response.ok) {
      const data = await response.json().catch(() => ({}))
      throw new Error(data?.error || `Download failed (${response.status})`)
    }
    return response.blob()
  },

  status: () => request('GET', '/api/status'),
  settings: () => request('GET', '/api/settings'),
  saveSettings: (payload) => request('PUT', '/api/settings', payload),
  testConnection: (payload) => request('POST', '/api/settings/test', payload),
}

// 图片附件直接在消息里显示：<img> 不能带请求头，所以 token 走查询参数。
export function fileUrl(fileId) {
  return `/api/files/${encodeURIComponent(fileId)}?token=${encodeURIComponent(getToken())}`
}
