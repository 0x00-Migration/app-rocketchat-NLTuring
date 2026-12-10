// 极简 WebSocket 服务端（RFC 6455）：握手、发文本帧、读关闭帧和心跳帧。
// 不用第三方库，也不依赖 Bun 的 WebSocket API，所以 Node.js 和 Bun 上行为一致。
// 应用只需要「服务端 → 浏览器」推事件，浏览器发来的文本帧一律忽略。
import { createHash } from 'node:crypto'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_FRAME = 1024 * 1024 // 浏览器发来的帧上限 1 MB，超过就断开

export function wsAccept(key) {
  return createHash('sha1').update(key + GUID).digest('base64')
}

// 服务端 → 浏览器：文本帧，不带掩码。
export function textFrame(text) {
  const payload = Buffer.from(text, 'utf8')
  const length = payload.length
  let head
  if (length < 126) {
    head = Buffer.alloc(2)
    head[0] = 0x81
    head[1] = length
  } else if (length < 65536) {
    head = Buffer.alloc(4)
    head[0] = 0x81
    head[1] = 126
    head.writeUInt16BE(length, 2)
  } else {
    head = Buffer.alloc(10)
    head[0] = 0x81
    head[1] = 127
    head.writeBigUInt64BE(BigInt(length), 2)
  }
  return Buffer.concat([head, payload])
}

export function controlFrame(opcode, payload = Buffer.alloc(0)) {
  return Buffer.concat([Buffer.from([0x80 | opcode, payload.length]), payload])
}

// 解析浏览器发来的帧。返回 { frames, rest, overflow }：rest 是没解完的字节，
// overflow 为 true 表示帧不合规或太大，调用方应当断开。
export function readFrames(chunk, pending) {
  const buffer = pending.length ? Buffer.concat([pending, chunk]) : chunk
  const frames = []
  let offset = 0
  while (buffer.length - offset >= 2) {
    const first = buffer[offset]
    const second = buffer[offset + 1]
    const opcode = first & 0x0f
    const masked = (second & 0x80) !== 0
    let length = second & 0x7f
    let cursor = offset + 2
    if (length === 126) {
      if (buffer.length < cursor + 2) break
      length = buffer.readUInt16BE(cursor)
      cursor += 2
    } else if (length === 127) {
      if (buffer.length < cursor + 8) break
      const big = buffer.readBigUInt64BE(cursor)
      if (big > BigInt(MAX_FRAME)) return { frames, rest: Buffer.alloc(0), overflow: true }
      length = Number(big)
      cursor += 8
    }
    if (!masked || length > MAX_FRAME) return { frames, rest: Buffer.alloc(0), overflow: true }
    if (buffer.length < cursor + 4 + length) break
    const mask = buffer.subarray(cursor, cursor + 4)
    const data = Buffer.from(buffer.subarray(cursor + 4, cursor + 4 + length))
    for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3]
    frames.push({ opcode, data })
    offset = cursor + 4 + length
  }
  return { frames, rest: buffer.subarray(offset), overflow: false }
}
