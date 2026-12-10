// 四条核心功能的端到端测试：在真实运行时里走一遍首次建管理员 → 建频道并发消息 → 讨论串与表情 → 上传下载 → 私信。
// 每个测试拿一个全新的隔离会话（空的数据目录），所以每个测试都从「首次建管理员」开始。
import { test, expect } from 'acdev/test'
import { MongoClient } from 'mongodb'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 测试会话的后端会连本机 MongoDB（没有 MongoDB 时用每个测试各自隔离的本地文件）。
// 同一个库被几个测试共用，所以每个测试开头先清空它，再刷新页面回到「首次设置」。
// 注意：这一步会清空本机 MongoDB 里名为 rocketchat 的库（只放这个应用的数据）。
async function resetStore() {
  const client = new MongoClient('mongodb://127.0.0.1:27017/?directConnection=true', { serverSelectionTimeoutMS: 800 })
  try {
    await client.connect()
    await client.db('rocketchat').dropDatabase()
  } catch {
    // 连不上 MongoDB：后端走本地文件存储，不用清。
  } finally {
    await client.close().catch(() => {})
  }
}

async function setup(app: any) {
  await resetStore()
  await app.reload()
  await app.getByRole('textbox', { name: /Username/ }).fill('admin')
  await app.getByRole('textbox', { name: /Password/ }).fill('secret123')
  await app.getByRole('button', { name: 'Create administrator' }).click()
  await expect(app.getByText('Live connection established')).toBeVisible()
}

async function newChannel(app: any, name: string) {
  await app.getByRole('button', { name: 'New channel' }).click()
  await app.getByRole('textbox', { name: 'Channel name' }).fill(name)
  await app.getByRole('button', { name: 'Create channel' }).click()
  await expect(app.getByRole('heading', { name: `#${name}` })).toBeVisible()
}

async function say(app: any, text: string) {
  await app.getByRole('textbox', { name: 'Message' }).fill(text)
  await app.getByRole('button', { name: 'Send' }).click()
}

test('首次建管理员，进入聊天界面，实时连接建立', async ({ app }) => {
  await setup(app)
  await expect(app!.getByRole('button', { name: 'New channel' })).toBeVisible()
  await expect(app!.getByRole('button', { name: 'New direct message' })).toBeVisible()
})

test('建频道并发消息', async ({ app }) => {
  await setup(app)
  await newChannel(app, 'e2e-general')
  await say(app, 'hello from e2e')
  await expect(app!.getByText('hello from e2e')).toBeVisible()
})

test('讨论串回复和表情回应', async ({ app }) => {
  await setup(app)
  await newChannel(app, 'e2e-thread')
  await say(app, 'parent message')
  await expect(app!.getByText('parent message')).toBeVisible()

  await app!.getByRole('button', { name: 'Reply in thread' }).click()
  await app!.getByRole('textbox', { name: 'Reply' }).fill('a thread reply')
  await app!.getByRole('button', { name: 'Send reply' }).click()
  await expect(app!.getByText('a thread reply')).toBeVisible()
  await expect(app!.getByRole('button', { name: '1 replies' })).toBeVisible()

  // 主消息列表里的「Add reaction」排在讨论串面板之前，取第一个。
  await app!.getByRole('button', { name: 'Add reaction' }).first().click()
  await app!.getByRole('button', { name: 'React with 👍' }).click()
  await expect(app!.getByRole('button', { name: 'React with 👍 (1)' })).toBeVisible()
})

test('上传一个文件并下载', async ({ app, acde }) => {
  await setup(app)
  await newChannel(app, 'e2e-files')
  const file = join(tmpdir(), `e2e-note-${Date.now()}.txt`)
  writeFileSync(file, 'e2e file content\n')

  await acde.chooseFiles(file)
  await app!.getByText('Attach file').click()
  await expect(app!.getByRole('button', { name: /^Remove e2e-note-/ })).toBeVisible()
  await app!.getByRole('button', { name: 'Send' }).click()
  await app!.getByRole('button', { name: /^Download e2e-note-/ }).click()
  await expect(app!.getByText(/Saved e2e-note-/)).toBeVisible()
})

test('私信：建用户后发起私信并发消息', async ({ app, acde }) => {
  await setup(app)
  const created = await acde.action('rocketchat', 'create-user', { username: 'bob', password: 'secret123', name: 'Bob' })
  expect(created).toMatchObject({ ok: true })

  await app!.getByRole('button', { name: 'New direct message' }).click()
  await app!.getByRole('textbox', { name: /Username/ }).fill('bob')
  await app!.getByRole('button', { name: 'Start direct message' }).click()
  await expect(app!.getByRole('heading', { name: '@bob' })).toBeVisible()
  await say(app, 'hello bob')
  await expect(app!.getByText('hello bob')).toBeVisible()
})
