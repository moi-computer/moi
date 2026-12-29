import { recordGatewayActivity } from '../collab/agent-activity'
import { chmod, rm } from 'node:fs/promises'
import { z } from 'zod'
import { getWorkspace } from '../workspaces/registry'
import { OperationError } from './files'
import { handleFileRequest } from './file-request'
import { spawnFileWorker } from './managed'
import { clearAllScratch, spawnShell } from './sandbox'
import { spawnWorkspaceCommand } from './commands'
import { expireUploads } from './staging'
import { getAppConfig } from '../app-config'
import { agentCommand } from '../agent-launcher'
import { serverEntry } from '../package-paths'

const executionId = z.string().uuid()
const execSchema = z.union([
  z.object({ command: z.string().min(1).max(100_000), id: executionId.optional() }).strict(),
  z.object({ cancel: executionId }).strict()
])
const commandSchema = z
  .object({ command: z.string(), args: z.array(z.string().max(100_000)).max(500).default([]) })
  .strict()
const processes = new Map<Bun.Subprocess, () => void>()
function stopChild(child: Bun.Subprocess) {
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    child.kill('SIGKILL')
  }
}
async function readOutput(source: ReadableStream<Uint8Array>, child: Bun.Subprocess) {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of source) {
    size += chunk.byteLength
    if (size > 8 * 1024 * 1024) {
      stopChild(child)
      throw new OperationError('Command output exceeded 8 MiB; use exec for streaming', 413)
    }
    chunks.push(chunk)
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}

function track(child: Bun.Subprocess, signal: AbortSignal, stop = () => stopChild(child)) {
  processes.set(child, stop)
  signal.addEventListener('abort', stop, { once: true })
  if (signal.aborted) stop()
  void child.exited.finally(() => {
    processes.delete(child)
    signal.removeEventListener('abort', stop)
  })
}
let sweep: ReturnType<typeof setInterval> | undefined
export function stopOperations() {
  clearInterval(sweep)
  for (const stop of processes.values()) stop()
  clearAllScratch()
}

// Distinct listener: these handlers are never mounted on the browser API.
export function createOperationsHandler(resolveWorkspace = getWorkspace) {
  const executions = new Map<string, Bun.Subprocess>()
  const cancelled = new Map<string, number>()
  return async (request: Request): Promise<Response> => {
    try {
      const url = new URL(request.url)
      const match = /^\/workspaces\/([A-Za-z0-9_-]+)\/(files\/(.+)|exec|commands)$/.exec(
        url.pathname
      )
      if (!match) return Response.json({ error: 'Not found' }, { status: 404 })
      const workspace = await resolveWorkspace(match[1]!)
      if (!workspace || workspace.remote)
        return Response.json({ error: 'Workspace unavailable' }, { status: 404 })
      recordGatewayActivity(workspace.id, request)
      const root = workspace.path
      function file(path: string, input: Request) {
        if (!getAppConfig().agentLauncher) return handleFileRequest(root, path, input)
        const { child, response, cancel } = spawnFileWorker(root, path, input)
        track(child, request.signal, cancel)
        return response
      }
      if (match[3]) {
        if (!['GET', 'HEAD', 'PUT', 'PATCH'].includes(request.method))
          throw new OperationError('Method not allowed', 405)
        return await file(decodeURIComponent(match[3]), request)
      }
      if (request.method !== 'POST')
        return Response.json({ error: 'Method not allowed' }, { status: 405 })
      if (match[2] === 'commands') {
        const { command, args } = commandSchema.parse(await request.json())
        if (command === 'access' && args.length === 1)
          return await file(args[0]!, new Request(request.url, { method: 'POST' }))
        const child = spawnWorkspaceCommand(root, command, args)
        track(child, request.signal)
        const [stdout, stderr, exitCode] = await Promise.all([
          readOutput(child.stdout, child),
          readOutput(child.stderr, child),
          child.exited
        ])
        return Response.json({ exitCode, stdout, stderr })
      }
      if (match[2] === 'exec') {
        const input = execSchema.parse(await request.json())
        const key = JSON.stringify([
          workspace.id,
          request.headers.get('x-moi-identity-id'),
          'cancel' in input ? input.cancel : input.id
        ])
        for (const [id, expires] of cancelled) if (expires < Date.now()) cancelled.delete(id)
        if ('cancel' in input) {
          // Retain a short cancellation marker in case it overtakes startup.
          cancelled.set(key, Date.now() + 60_000)
          const running = executions.get(key)
          if (running) stopChild(running)
          return Response.json({ cancelled: true })
        }
        if (cancelled.has(key)) throw new OperationError('Execution was cancelled', 409)
        if (input.id && executions.has(key))
          throw new OperationError('Execution already exists', 409)
        const child = spawnShell(workspace.id, root, input.command)
        track(child, request.signal)
        if (input.id) {
          executions.set(key, child)
          void child.exited.finally(() => executions.delete(key))
        }
        const encoder = new TextEncoder()
        const stream = new TransformStream<Uint8Array, Uint8Array>()
        const writer = stream.writable.getWriter()
        const send = (event: unknown) => writer.write(encoder.encode(JSON.stringify(event) + '\n'))
        const read = async (type: string, source: ReadableStream<Uint8Array>) => {
          const decoder = new TextDecoder()
          for await (const bytes of source)
            await send({ type, data: decoder.decode(bytes, { stream: true }) })
          const tail = decoder.decode()
          if (tail) await send({ type, data: tail })
        }
        void writer.closed.catch(() => stopChild(child))
        void Promise.all([read('stdout', child.stdout), read('stderr', child.stderr), child.exited])
          .then(async ([, , code]) => {
            await send({ type: 'exit', code })
            await writer.close()
          })
          .catch(async error => {
            stopChild(child)
            await writer.abort(error).catch(() => {})
          })
        return new Response(stream.readable, {
          headers: {
            'content-type': 'application/x-ndjson',
            'cache-control': 'no-store, no-transform',
            'content-encoding': 'identity',
            'x-content-type-options': 'nosniff'
          }
        })
      }
      return Response.json({ error: 'Method not allowed' }, { status: 405 })
    } catch (error) {
      const status =
        error instanceof OperationError
          ? error.status
          : error instanceof z.ZodError || error instanceof SyntaxError || error instanceof URIError
            ? 400
            : 500
      if (status === 500) console.error('[operations]', error)
      return Response.json(
        {
          error:
            error instanceof OperationError
              ? error.message
              : status === 400
                ? 'Invalid operation request'
                : 'Operation failed'
        },
        { status }
      )
    }
  }
}
export async function startOperations(socket: string) {
  await rm(socket, { force: true })
  const handle = createOperationsHandler()
  const server = Bun.serve({
    ...({ unix: socket } as unknown as { port: number }),
    idleTimeout: 0,
    fetch(request, server) {
      if (request.method === 'PUT' || request.method === 'PATCH') server.timeout(request, 60)
      return handle(request)
    }
  })
  await chmod(socket, 0o660)
  return server
}

export function startUploadCleanup() {
  clearInterval(sweep)
  sweep = setInterval(() => {
    void expireUploads().catch(error => console.error('[operations] Upload cleanup failed', error))
    if (!getAppConfig().agentLauncher) return
    try {
      Bun.spawn(agentCommand([process.execPath, serverEntry('operations/expire-uploads.ts')]), {
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'inherit'
      })
    } catch (error) {
      console.error('[operations] Could not start upload cleanup', error)
    }
  }, 60_000)
  sweep.unref()
}
