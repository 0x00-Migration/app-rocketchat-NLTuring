// 管理页：用户、服务器设置、运行状态。只有管理员能打开。
import { api } from './api.js'
import { el, toast, field } from './dom.js'
import { t } from './strings.js'

function userRow(user, me, onChange) {
  const self = user.id === me.id
  const toggle = self
    ? null
    : el(
        'button',
        {
          type: 'button',
          class: 'ghost',
          'aria-label': `${user.active ? t('admin.deactivate') : t('admin.activate')} ${user.username}`,
          onclick: async () => {
            try {
              await api.updateUser(user.id, { active: !user.active })
              onChange()
            } catch (error) {
              toast(error.message, 'bad')
            }
          },
        },
        user.active ? t('admin.deactivate') : t('admin.activate'),
      )
  return el(
    'tr',
    {},
    el('td', {}, el('strong', {}, user.username), self ? ` (${t('admin.you')})` : ''),
    el('td', {}, user.name || ''),
    el('td', {}, user.email || ''),
    el('td', {}, user.role === 'admin' ? t('admin.role.admin') : t('admin.role.user')),
    el('td', {}, user.active ? t('admin.active') : t('admin.inactive')),
    el('td', {}, toggle),
  )
}

function createUserForm(onCreated) {
  const username = el('input', { type: 'text', name: 'username', required: 'required', autocomplete: 'off' })
  const name = el('input', { type: 'text', name: 'name', autocomplete: 'off' })
  const email = el('input', { type: 'email', name: 'email', autocomplete: 'off' })
  const password = el('input', {
    type: 'password',
    name: 'password',
    required: 'required',
    minlength: '6',
    autocomplete: 'new-password',
  })
  const role = el(
    'select',
    { name: 'role' },
    el('option', { value: 'user' }, t('admin.role.user')),
    el('option', { value: 'admin' }, t('admin.role.admin')),
  )
  const error = el('p', { class: 'error', role: 'alert' })
  const form = el(
    'form',
    {
      class: 'grid form-card',
      onsubmit: async (event) => {
        event.preventDefault()
        error.textContent = ''
        try {
          const answer = await api.createUser({
            username: username.value.trim(),
            name: name.value.trim(),
            email: email.value.trim(),
            password: password.value,
            role: role.value,
          })
          toast(t('admin.created', { username: answer.user.username }), 'good')
          form.reset()
          onCreated()
        } catch (err) {
          error.textContent = err.message
        }
      },
    },
    field(t('auth.username'), username, t('auth.username.hint')),
    field(t('auth.name'), name, t('auth.optional')),
    field(t('auth.email'), email, t('auth.optional')),
    field(t('auth.password'), password, t('auth.password.hint')),
    field(t('admin.role'), role),
    el('button', { type: 'submit', class: 'primary' }, t('admin.createUser')),
    error,
  )
  return form
}

function settingsForm(onSaved) {
  const serverName = el('input', { type: 'text', name: 'serverName', autocomplete: 'off' })
  const mongoUrl = el('input', { type: 'text', name: 'mongoUrl', autocomplete: 'off', spellcheck: 'false' })
  const mongoDb = el('input', { type: 'text', name: 'mongoDb', autocomplete: 'off', spellcheck: 'false' })
  const result = el('p', { class: 'hint', role: 'status' })
  const error = el('p', { class: 'error', role: 'alert' })
  const form = el(
    'form',
    {
      class: 'grid form-card',
      onsubmit: async (event) => {
        event.preventDefault()
        error.textContent = ''
        result.textContent = ''
        try {
          await api.saveSettings({
            serverName: serverName.value.trim(),
            mongoUrl: mongoUrl.value.trim(),
            mongoDb: mongoDb.value.trim(),
          })
          toast(t('admin.saved'), 'good')
          onSaved()
        } catch (err) {
          error.textContent = err.message
        }
      },
    },
    field(t('admin.serverName'), serverName),
    field(t('admin.mongoUrl'), mongoUrl),
    field(t('admin.mongoDb'), mongoDb),
    el(
      'div',
      { class: 'row' },
      el(
        'button',
        {
          type: 'button',
          onclick: async () => {
            error.textContent = ''
            result.textContent = t('common.loading')
            try {
              const answer = await api.testConnection({ mongoUrl: mongoUrl.value.trim(), mongoDb: mongoDb.value.trim() })
              result.textContent = answer.ok ? t('admin.testOk') : t('admin.testFailed', { reason: answer.message })
              result.className = answer.ok ? 'hint ok' : 'hint warn'
            } catch (err) {
              result.textContent = ''
              error.textContent = err.message
            }
          },
        },
        t('admin.test'),
      ),
      el('button', { type: 'submit', class: 'primary' }, t('admin.save')),
    ),
    result,
    error,
  )
  api
    .settings()
    .then((answer) => {
      serverName.value = answer.settings.serverName ?? ''
      mongoUrl.value = answer.settings.mongoUrl ?? ''
      mongoDb.value = answer.settings.mongoDb ?? ''
    })
    .catch((err) => {
      error.textContent = err.message
    })
  return form
}

export function renderAdmin(container, state, { refreshUsers, refreshStatus, onBack }) {
  const usersBody = el('tbody')
  const statusBox = el('div', { class: 'status' })

  const drawUsers = async () => {
    await refreshUsers()
    usersBody.replaceChildren(...state.users.map((user) => userRow(user, state.user, drawUsers)))
  }

  const drawStatus = async () => {
    try {
      const answer = await api.status()
      const store = answer.store
      statusBox.replaceChildren(
        el(
          'dl',
          {},
          el('dt', {}, t('admin.store')),
          el('dd', {}, store.kind === 'mongo' ? t('admin.store.mongo') : t('admin.store.file')),
          el('dt', {}, t('admin.counts')),
          el('dd', {}, t('admin.records', store.counts)),
          el('dt', {}, t('admin.realtime')),
          el('dd', {}, String(answer.realtime.clients)),
        ),
        store.kind !== 'mongo' && store.autoRetry ? el('p', { class: 'hint' }, t('admin.store.retrying')) : null,
      )
    } catch (error) {
      statusBox.replaceChildren(el('p', { class: 'error' }, error.message))
    }
  }

  const afterChange = async () => {
    await Promise.all([drawUsers(), drawStatus(), refreshStatus()])
  }

  const head = (title) => el('h2', {}, title)
  container.replaceChildren(
    el(
      'header',
      { class: 'page-head' },
      el('h1', {}, t('admin.title')),
      el('button', { type: 'button', class: 'ghost', onclick: onBack }, t('admin.back')),
    ),
    el(
      'section',
      { class: 'card', 'aria-label': t('admin.users') },
      head(t('admin.users')),
      el(
        'table',
        {},
        el(
          'thead',
          {},
          el(
            'tr',
            {},
            ...[t('auth.username'), t('auth.name'), t('auth.email'), t('admin.role'), t('admin.status2'), t('admin.actions')].map(
              (label) => el('th', { scope: 'col' }, label),
            ),
          ),
        ),
        usersBody,
      ),
    ),
    el('section', { class: 'card', 'aria-label': t('admin.newUser') }, head(t('admin.newUser')), createUserForm(drawUsers)),
    el(
      'section',
      { class: 'card', 'aria-label': t('admin.settings') },
      head(t('admin.settings')),
      settingsForm(afterChange),
    ),
    el('section', { class: 'card', 'aria-label': t('admin.status') }, head(t('admin.status')), statusBox),
  )
  afterChange()
}
