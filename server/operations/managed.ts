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
        if (parsed.success)
          result.resolve(new Response(request.method === 'HEAD' ? null : proc.stdout, parsed.data))
      }
    }
  )
  void child.exited.then(() => result.reject(new OperationError('File worker unavailable', 503)))
  async function forward() {
    if (request.body) {
      for await (const chunk of request.body) {
        child.stdin.write(chunk)
        await child.stdin.flush()
      }
    }
    await child.stdin.end()
  }
  void forward().catch(error => {
    child.kill('SIGKILL')
    result.reject(error)
  })
  return { child, response: result.promise }
}
