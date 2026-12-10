// 应用入口：单个进程同时提供 HTTP 接口和 WebSocket 实时推送。
// 只用 Node 标准库（node:http / node:crypto），不依赖任何 Bun 专有接口，
// 所以同一份产物在 Bun 和 Node.js 上都能跑。
import { createServer } from 'node:http'
import { store } from './src/server/store.js'
import { createHttpHandler, handleUpgrade } from './src/server/node.js'

const PORT = Number(process.env.PORT ?? 3000)

async function start() {
  await store.connect()
  store.startRetry()

  const server = createServer(createHttpHandler())
  server.on('upgrade', (req, socket, head) => {
    handleUpgrade(req, socket, head).catch(() => socket.destroy())
  })
  server.listen(PORT)

  const shutdown = () => {
    server.close()
    process.exit(0)
  }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)

  console.log(`[api] 已启动：store=${store.kind}${store.reason ? `（${store.reason}）` : ''}`)
  return server
}

start().catch((error) => {
  console.error('[startup]', error)
  process.exit(1)
})
