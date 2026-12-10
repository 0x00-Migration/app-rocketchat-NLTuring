// 应用入口：决定显示「首次设置」「登录」还是聊天界面。
import { api, getToken, setToken } from './api.js'
import { el, toast, field } from './dom.js'
import { t, setDocumentTitle } from './strings.js'
import { renderChat, loadInitial, connectRealtime, teardownChat, state, showChat } from './chat.js'
import { installActions, setCurrentUser } from './agent-actions.js'

const app = document.querySelector('#app')

function authForm(mode) {
  const setup = mode === 'setup'
  const username = el('input', { type: 'text', name: 'username', required: 'required', autocomplete: 'username' })
  const name = el('input', { type: 'text', name: 'name', autocomplete: 'name' })
  const email = el('input', { type: 'email', name: 'email', autocomplete: 'email' })
  const password = el('input', {
    type: 'password',
    name: 'password',
    required: 'required',
    minlength: '6',
    autocomplete: setup ? 'new-password' : 'current-password',
  })
  const error = el('p', { class: 'error', role: 'alert' })
  const submit = el('button', { type: 'submit', class: 'primary' }, setup ? t('auth.setup.submit') : t('auth.login.submit'))
  const form = el(
    'form',
    {
      class: 'grid',
      onsubmit: async (event) => {
        event.preventDefault()
        error.textContent = ''
        submit.disabled = true
        try {
          const payload = {
            username: username.value.trim(),
            password: password.value,
            ...(setup ? { name: name.value.trim(), email: email.value.trim() } : {}),
          }
          const answer = await (setup ? api.setupAdmin(payload) : api.login(payload))
          setToken(answer.token)
          await enter(answer.user)
        } catch (err) {
          error.textContent = err.message
        } finally {
          submit.disabled = false
        }
      },
    },
    field(t('auth.username'), username, setup ? t('auth.username.hint') : ''),
    setup ? field(t('auth.name'), name, t('auth.optional')) : null,
    setup ? field(t('auth.email'), email, t('auth.optional')) : null,
    field(t('auth.password'), password, setup ? t('auth.password.hint') : ''),
    submit,
    error,
  )
  return el(
    'main',
    { class: 'auth' },
    el('img', { src: './icon.svg', alt: '', class: 'auth-logo' }),
    el('h1', {}, setup ? t('auth.setup.title') : t('auth.login.title')),
    setup ? el('p', { class: 'hint' }, t('auth.setup.subtitle')) : null,
    form,
  )
}

function showAuth(mode) {
  teardownChat()
  setCurrentUser(null)
  setDocumentTitle(t('app.name'))
  app.setAttribute('aria-busy', 'false')
  app.replaceChildren(authForm(mode))
}

async function enter(user) {
  state.user = user
  state.serverName = 'Rocket.Chat'
  setCurrentUser(user)
  app.setAttribute('aria-busy', 'false')
  renderChat(app, {
    onLogout: async () => {
      try {
        await api.logout()
      } catch {}
      setToken('')
      showAuth('login')
    },
  })
  try {
    const me = await api.me()
    state.serverName = me.serverName || state.serverName
    setDocumentTitle(state.serverName)
  } catch {}
  connectRealtime()
  try {
    await loadInitial()
  } catch (error) {
    toast(error.message, 'bad')
  }
}

async function boot() {
  installActions({ onAuthChange: async (user) => (user ? enter(user) : showAuth('login')) })
  let info
  try {
    info = await api.info()
  } catch (error) {
    app.setAttribute('aria-busy', 'false')
    app.replaceChildren(
      el('main', { class: 'auth' }, el('h1', {}, t('common.error')), el('p', { class: 'error', role: 'alert' }, error.message)),
    )
    return
  }
  if (getToken()) {
    try {
      const me = await api.me()
      await enter(me.user)
      return
    } catch {
      setToken('')
    }
  }
  showAuth(info.needsSetup ? 'setup' : 'login')
}

boot()
