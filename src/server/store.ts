// 数据层：优先 MongoDB（现场安装、地址可配置），连不上时退到本地 JSON 文件，
// 这样没装 MongoDB 的机器上应用照样能用，页面会标明当前用的是哪一种。
import { readFileSync, writeFileSync, mkdirSync, renameSync, openSync, closeSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { settings, APP_DATA } from './config.js'

export const COLLECTIONS = ['users', 'sessions', 'rooms', 'messages', 'files', 'reactions']

// mongodb 驱动按需加载：只有连 MongoDB 时才加载它。加载不了（例如运行时不支持它的
// 打包形式）就退到本地文件存储，并把原因如实显示在页面上。
let mongo = null // null = 还没加载；false = 加载失败；对象 = 已加载
let mongoError = ''

export async function loadMongo() {
  if (mongo === null) {
    try {
      mongo = await import('mongodb')
    } catch (error) {
      mongo = false
      mongoError = String(error?.message || error).split('\n')[0]
    }
  }
  return mongo || null
}

export function mongoLoadError() {
  return mongoError
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function matches(doc, filter) {
  for (const [key, want] of Object.entries(filter || {})) {
    const got = doc[key]
    if (want && typeof want === 'object' && !Array.isArray(want)) {
      if ('$in' in want && !want.$in.includes(got)) return false
      if ('$ne' in want && want.$ne === got) return false
      if ('$gt' in want && !(got > want.$gt)) return false
      if ('$gte' in want && !(got >= want.$gte)) return false
      if ('$lt' in want && !(got < want.$lt)) return false
      if ('$lte' in want && !(got <= want.$lte)) return false
      continue
    }
    if (Array.isArray(got)) {
      if (!got.includes(want)) return false
    } else if (got !== want) return false
  }
  return true
}

function compare(a, b) {
  if (a === b) return 0
  return a < b ? -1 : 1
}

// ---- 本地文件存储（降级用） ----
// 每次读操作前重新读盘，写入时用锁文件串行化，落盘走「临时文件 + 改名」，
// 读者不会看到写了一半的文件。
class FileCollection {
  constructor(name) {
    this.name = name
    this.path = join(APP_DATA, 'data', `${name}.json`)
    this.docs = []
  }

  load() {
    try {
      this.docs = JSON.parse(readFileSync(this.path, 'utf8'))
    } catch {
      this.docs = []
    }
  }

  persist() {
    mkdirSync(join(APP_DATA, 'data'), { recursive: true })
    const tmp = `${this.path}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(this.docs))
    renameSync(tmp, this.path)
  }

  read(filter = {}, options = {}) {
    this.load()
    let rows = this.docs.filter((doc) => matches(doc, filter)).map(clone)
    if (options.sort) {
      const [key, dir] = Object.entries(options.sort)[0]
      rows.sort((a, b) => compare(a[key], b[key]) * (dir < 0 ? -1 : 1))
    }
    if (options.skip) rows = rows.slice(options.skip)
    if (options.limit) rows = rows.slice(0, options.limit)
    return rows
  }

  // 写：拿锁 → 重新读盘 → 改 → 落盘 → 放锁。
  write(mutate) {
    const lock = `${this.path}.lock`
    mkdirSync(join(APP_DATA, 'data'), { recursive: true })
    for (let attempt = 0; attempt < 100; attempt++) {
      let fd
      try {
        fd = openSync(lock, 'wx')
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
        sleep(20)
        continue
      }
      try {
        this.load()
        const result = mutate(this.docs)
        if (result?.changed !== false) this.persist()
        return result?.value ?? 0
      } finally {
        closeSync(fd)
        try {
          unlinkSync(lock)
        } catch {}
      }
    }
    throw new Error(`本地存储忙（${this.name}），稍后再试`)
  }

  find(filter, options) {
    return this.read(filter, options)
  }

  findOne(filter, options) {
    return this.read(filter, { ...options, limit: 1 })[0] ?? null
  }

  count(filter = {}) {
    return this.read(filter).length
  }

  insert(doc) {
    const row = clone(doc)
    this.write((docs) => {
      docs.push(row)
      return { value: clone(row) }
    })
    return clone(row)
  }

  update(filter, patch) {
    return this.write((docs) => {
      const row = docs.find((doc) => matches(doc, filter))
      if (!row) return { value: 0, changed: false }
      for (const [key, value] of Object.entries(patch)) {
        if (key === '$set') Object.assign(row, clone(value))
        else if (!key.startsWith('$')) row[key] = clone(value)
      }
      return { value: 1 }
    })
  }

  remove(filter) {
    return this.write((docs) => {
      const kept = docs.filter((doc) => !matches(doc, filter))
      const removed = docs.length - kept.length
      docs.length = 0
      docs.push(...kept)
      return { value: removed, changed: removed > 0 }
    })
  }

  ensureIndexes() {}
}

// ---- MongoDB 存储 ----
class MongoCollection {
  constructor(collection) {
    this.collection = collection
  }

  async find(filter = {}, options = {}) {
    let cursor = this.collection.find(filter)
    if (options.sort) cursor = cursor.sort(options.sort)
    if (options.skip) cursor = cursor.skip(options.skip)
    if (options.limit) cursor = cursor.limit(options.limit)
    return cursor.toArray()
  }

  async findOne(filter = {}) {
    return this.collection.findOne(filter)
  }

  async count(filter = {}) {
    return this.collection.countDocuments(filter)
  }

  async insert(doc) {
    await this.collection.insertOne(doc)
    return doc
  }

  async update(filter, patch) {
    const res = await this.collection.updateOne(filter, patch)
    return res.matchedCount
  }

  async remove(filter) {
    const res = await this.collection.deleteMany(filter)
    return res.deletedCount
  }

  async ensureIndexes() {
    const name = this.collection.collectionName
    if (name === 'users') {
      await this.collection.createIndex({ username: 1 }, { unique: true })
      await this.collection.createIndex({ email: 1 }, { unique: true, sparse: true })
    }
    if (name === 'sessions') await this.collection.createIndex({ token: 1 }, { unique: true })
    if (name === 'rooms') await this.collection.createIndex({ usernames: 1 })
    if (name === 'messages') {
      await this.collection.createIndex({ rid: 1, threadId: 1, ts: 1 })
    }
  }
}

// 统一的门面：两种实现的方法都是异步的，调用方一视同仁。
class Store {
  kind = 'file'
  reason = '尚未连接'
  url = ''
  client = null
  db = null
  file = {}

  constructor() {
    for (const name of COLLECTIONS) this.file[name] = new FileCollection(name)
  }

  collection(name) {
    if (!COLLECTIONS.includes(name)) throw new Error(`未知的集合 ${name}`)
    return this.kind === 'mongo' ? new MongoCollection(this.db.collection(name)) : this.file[name]
  }

  // 先按配置的地址连；带 directConnection 的地址连不上时，再去掉这个参数试一次
  // （副本集通告的主机名能解析时，不带这个参数更合适）。
  candidates() {
    const url = settings.mongoUrl
    if (!url.includes('directConnection=true')) return [url]
    const plain = url.replace(/([?&])directConnection=true&?/, '$1').replace(/[?&]$/, '')
    return [url, plain]
  }

  async connect() {
    if (this.kind === 'mongo') return 'mongo'
    const driver = await loadMongo()
    if (!driver) {
      this.reason = `mongodb 驱动加载失败（${mongoLoadError()}）`
      if (!this.reported) {
        this.reported = true
        console.log(`[store] ${this.reason}，改用本地文件存储`)
      }
      return this.kind
    }
    for (const url of this.candidates()) {
      const client = new driver.MongoClient(url, {
        serverSelectionTimeoutMS: 1200,
        connectTimeoutMS: 1200,
        // 没有邮箱的用户不写 email 字段（唯一索引下两个空值会冲突）。
        ignoreUndefined: true,
      })
      try {
        await client.connect()
        const db = client.db(settings.mongoDb)
        await db.command({ ping: 1 })
        this.client = client
        this.db = db
        this.kind = 'mongo'
        this.url = url
        this.reason = ''
        for (const name of COLLECTIONS) await new MongoCollection(db.collection(name)).ensureIndexes()
        console.log(`[store] MongoDB 已连接：${url}/${settings.mongoDb}`)
        return 'mongo'
      } catch (error) {
        this.reason = String(error?.message || error).split('\n')[0]
        await client.close().catch(() => {})
      }
    }
    if (!this.reported) {
      this.reported = true
      console.log(`[store] MongoDB 不可用（${this.reason}），改用本地文件存储`)
    }
    return this.kind
  }

  // 改过地址后重新连接：先断开，再按新地址连一次。
  async reconnect() {
    if (this.client) {
      await this.client.close().catch(() => {})
      this.client = null
      this.db = null
    }
    this.kind = 'file'
    this.url = ''
    this.reason = '尚未连接'
    this.reported = false
    return this.connect()
  }

  // 后台重试：只有本地还没写过数据时才自动切过去，免得用户看到数据「消失」。
  startRetry(intervalMs = 20_000) {
    if (this.retryTimer) return
    this.retryTimer = setInterval(async () => {
      if (this.kind === 'mongo') return
      try {
        const empty = await this.isEmpty()
        if (!empty) return
        await this.connect()
      } catch {}
    }, intervalMs)
    this.retryTimer.unref?.()
  }

  async isEmpty() {
    for (const name of COLLECTIONS) {
      if (await this.file[name].count({})) return false
    }
    return true
  }

  async status() {
    return {
      kind: this.kind,
      reason: this.reason,
      url: settings.mongoUrl,
      connectedTo: this.url,
      database: settings.mongoDb,
      counts: {
        users: await this.collection('users').count({}),
        rooms: await this.collection('rooms').count({}),
        messages: await this.collection('messages').count({}),
        files: await this.collection('files').count({}),
      },
    }
  }
}

export const store = new Store()
