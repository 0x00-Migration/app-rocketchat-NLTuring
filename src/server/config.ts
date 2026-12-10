// 运行配置：环境变量优先，其次写到数据目录的 settings.json（页面里改的会存这里）。
import { join } from 'node:path'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'

export const APP_DATA = process.env.ACDE_APP_DATA || process.cwd()
export const SETTINGS_FILE = join(APP_DATA, 'settings.json')
// 上传的文件内容放数据目录，文件元信息（名字、类型、大小、所属房间）放存储层。
export const FILES_DIR = join(APP_DATA, 'files')

const DEFAULTS = {
  // 现场安装的 MongoDB。directConnection 让单节点（standalone 或单成员副本集）都能连上，
  // 不会因为副本集通告的主机名解析不了而失败。
  mongoUrl: 'mongodb://127.0.0.1:27017/?directConnection=true',
  mongoDb: 'rocketchat',
  serverName: 'Rocket.Chat',
}

export function loadSettings() {
  let saved = {}
  try {
    saved = JSON.parse(readFileSync(SETTINGS_FILE, 'utf8'))
  } catch {}
  return {
    ...DEFAULTS,
    ...saved,
    mongoUrl: process.env.ROCKETCHAT_MONGO_URL || saved.mongoUrl || DEFAULTS.mongoUrl,
    mongoDb: process.env.ROCKETCHAT_MONGO_DB || saved.mongoDb || DEFAULTS.mongoDb,
    serverName: saved.serverName || DEFAULTS.serverName,
  }
}

// 进程内共用的一份；改设置时原地更新，store 下次连接就读到新值。
export const settings = loadSettings()

export function saveSettings(patch) {
  const next = { ...loadSettings(), ...patch }
  mkdirSync(APP_DATA, { recursive: true })
  writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2))
  Object.assign(settings, next)
  return next
}
