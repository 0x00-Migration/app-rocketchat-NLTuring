// 把文件存到用户的「下载」文件夹（acde:fs 的 downloads 位置）。
// 不用「另存为」对话框：总管 AI 操作页面时没法点系统的文件对话框。
import { fs } from 'acde:fs'

// 同名文件不覆盖：依次试「name」「name (2)」「name (3)」……
async function uniqueName(name) {
  const dot = name.lastIndexOf('.')
  const base = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  for (let i = 1; i <= 50; i++) {
    const candidate = i === 1 ? name : `${base} (${i})${ext}`
    try {
      await fs.stat('downloads', candidate)
    } catch {
      return candidate
    }
  }
  return `${base}-${Date.now()}${ext}`
}

export async function saveToDownloads(name, bytes) {
  const safe = String(name || 'file').replace(/[\\/]+/g, '_')
  const target = await uniqueName(safe)
  await fs.writeFile('downloads', target, bytes)
  return { name: target, folder: 'Downloads', bytes: bytes.length }
}
