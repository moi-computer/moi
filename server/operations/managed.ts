import { z } from 'zod'
import { agentCommand } from '../agent-launcher'
import { serverEntry } from '../package-paths'
import { OperationError } from './files'

const metadata = z.object({
  status: z.number().int().min(200).max(599),
  headers: z.record(z.string(), z.string())
})

export function spawnFileWorker(root: string, path: string, request: Request) {
  if (!path || path.includes('\0')) throw new OperationError('Invalid file path')
  const headers = new Headers()
  for (const key of ['content-type', 'content-length']) {
    const value = request.headers.get(key)
    if (value) headers.set(key, value)
  }
  const result = Promise.withResolvers<Response>()
  const writing = request.method === 'PUT' || request.method === 'PATCH'
  const reader = request.body?.getReader()
  const child = Bun.spawn(
    agentCommand([
      process.execPath,
      '--no-env-file',
      serverEntry('operations/file-worker.ts'),
      root,
      path,
      request.method,
      JSON.stringify(headers.toJSON())
    ]),
    {
      cwd: '/',
      env: { PATH: '/usr/local/bin:/usr/bin:/bin' },
      detached: true,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'inherit',
      ipc(message, proc) {
        const parsed = metadata.safeParse(message)
        if (parsed.success) {
          void reader?.cancel().catch(() => {})
          result.resolve(new Response(request.method === 'HEAD' ? null : proc.stdout, parsed.data))
        }
      }
    }
  )
  let cancelled = false
  function cancel() {
    if (cancelled) return
    cancelled = true
    void reader?.cancel().catch(() => {})
    try {
      child.send('abort')
    } catch {
      child.disconnect()
    }
  }
  void child.exited.then(() => {
    void reader?.cancel().catch(() => {})
    result.reject(new OperationError('File worker unavailable', 503))
  })
  async function forward() {
    let bytes = 0
    try {
      while (reader && !cancelled) {
        const { done, value } = await reader.read()
        if (done || cancelled) break
        bytes += value.byteLength
        child.stdin.write(value)
        await child.stdin.flush()
      }
      if (writing && !cancelled && !request.signal.aborted) child.send(bytes)
    } catch {
      cancel()
    } finally {
      await child.stdin.end()
    }
  }
  void forward().catch(cancel)
  return { child, response: result.promise, cancel: writing ? cancel : undefined }
}
