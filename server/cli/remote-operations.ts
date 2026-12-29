import { defineCommand } from 'citty'
import { mkdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { z } from 'zod'
import { remoteRequest } from '../remote/client'
import { remoteFileStat, uploadFile } from '../remote/upload'
import { cloudRoutes } from '../remote/routes'
import { currentRemoteWorkspace } from '../remote/workspace'
import { resolveWorkspaceRoot } from '../skills/version'
import { getLayoutPath, loadWorkspaceFileConfig } from '../workspaces/layout'

const json = { type: 'boolean' as const, description: 'Print JSON result' }
const commandResult = z.object({
  exitCode: z.number().int(),
  stdout: z.string(),
  stderr: z.string()
})
async function printCommandResult(response: Response, json = false) {
  const result = commandResult.parse(await response.json())
  if (json) console.log(JSON.stringify(result))
  else {
    process.stdout.write(result.stdout)
    process.stderr.write(result.stderr)
  }
  process.exitCode = result.exitCode < 0 ? 1 : result.exitCode
}

/** Ordinary workspace commands can use the folder's remote link automatically. */
export async function runLinkedWorkspaceCommand(command: string, args: string[], folder: string) {
  const linked = await currentRemoteWorkspace(folder)
  if (!linked) return false
  const response = await remoteRequest(cloudRoutes.commands.path(linked), {
    method: 'POST',
    body: JSON.stringify({ command, args }),
    contentType: 'application/json'
  })
  await printCommandResult(response)
  return true
}
const execEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('stdout'), data: z.string() }),
  z.object({ type: z.literal('stderr'), data: z.string() }),
  z.object({ type: z.literal('exit'), code: z.number().int() })
])
async function target() {
  const current = await currentRemoteWorkspace()
  if (!current) {
    const root = await resolveWorkspaceRoot(process.cwd())
    const config = await loadWorkspaceFileConfig(root)
    let message = 'This folder is not linked to a remote workspace'
    if (!config.remote && (await Bun.file(getLayoutPath(root)).exists())) {
      const name = Bun.stripANSI(config.name || basename(root)).replace(
        // oxlint-disable-next-line no-control-regex -- Workspace names must not control the terminal.
        /[\u0000-\u001f\u007f-\u009f]/g,
        ''
      )
      message += `\nIt is an existing local workspace: ${name}`
    }
    throw new Error(message)
  }
  type Options = Parameters<typeof remoteRequest>[1]
  return {
    access: (file: string) =>
      remoteRequest(cloudRoutes.commands.path(current), {
        method: 'POST',
        body: JSON.stringify({ command: 'access', args: [file] }),
        contentType: 'application/json'
      }),
    file: (file: string, options?: Options) =>
      remoteRequest(cloudRoutes.files.path(current, file), options),
    exec: (options?: Options) => remoteRequest(cloudRoutes.exec.path(current), options)
  }
}
async function stdin() {
  if (process.stdin.isTTY) throw new Error('Supply content or pipe it on stdin')
  return Bun.stdin.text()
}

export function remoteOperations(report: (action: () => Promise<void>) => Promise<void>) {
  const access = defineCommand({
    meta: { name: 'access', description: 'Check whether the app worker can read a remote file' },
    args: {
      file: { type: 'positional', required: true },
      'as-worker': { type: 'boolean', description: 'Check as the app worker (default)' },
      json
    },
    run: ({ args }) =>
      report(async () => {
        const response = await (await target()).access(args.file)
        const result = z
          .object({ readable: z.boolean(), error: z.string().optional() })
          .parse(await response.json())
        console.log(
          args.json
            ? JSON.stringify(result)
            : result.readable
              ? 'Readable'
              : `Not readable: ${result.error}`
        )
        if (!result.readable) process.exitCode = 1
      })
  })
  const read = defineCommand({
    meta: { name: 'read', description: 'Read a remote workspace file to stdout' },
    args: { file: { type: 'positional', required: true } },
    run: ({ args }) =>
      report(async () => {
        const response = await (await target()).file(args.file)
        if (response.body)
          for await (const chunk of response.body) await Bun.write(Bun.stdout, chunk)
      })
  })
  const write = defineCommand({
    meta: { name: 'write', description: 'Write a remote file; content argument or stdin' },
    args: {
      file: { type: 'positional', required: true },
      content: { type: 'positional', required: false },
      json
    },
    run: ({ args }) =>
      report(async () => {
        const response = await (
          await target()
        ).file(args.file, {
          method: 'PUT',
          body: args.content ?? (await stdin()),
          contentType: 'application/octet-stream'
        })
        console.log(args.json ? JSON.stringify(await response.json()) : `Wrote ${args.file}`)
      })
  })
  const patch = defineCommand({
    meta: {
      name: 'patch',
      description: 'Apply a unified diff to a remote file (stdin or --patch-file)'
    },
    args: {
      file: { type: 'positional', required: true },
      'patch-file': { type: 'string' },
      json
    },
    run: ({ args }) =>
      report(async () => {
        const diff = args['patch-file']
          ? await Bun.file(resolve(args['patch-file'])).text()
          : await stdin()
        const response = await (
          await target()
        ).file(args.file, {
          method: 'PATCH',
          body: JSON.stringify({ patch: diff }),
          contentType: 'application/json'
        })
        console.log(args.json ? JSON.stringify(await response.json()) : `Patched ${args.file}`)
      })
  })
  const stat = defineCommand({
    meta: { name: 'stat', description: 'Check remote file size, SHA-256 and revision' },
    args: { file: { type: 'positional', required: true }, json },
    run: ({ args }) =>
      report(async () => {
        const remote = await target()
        const result = await remoteFileStat(options => remote.file(args.file, options))
        console.log(
          args.json
            ? JSON.stringify(result)
            : result.exists
              ? `${result.bytes} bytes\nSHA-256: ${result.sha256}\nRevision: ${result.revision}`
              : 'File not found'
        )
      })
  })
  const upload = defineCommand({
    meta: {
      name: 'file-upload',
      description: 'Upload a file or - for stdin, up to 100 MB (100,000,000 bytes)'
    },
    args: {
      source: { type: 'positional', required: true },
      destination: { type: 'positional', required: true },
      'if-match': { type: 'string', description: 'Replace only this remote revision' },
      'create-only': { type: 'boolean', description: 'Fail if the remote file exists' },
      json
    },
    run: ({ args }) =>
      report(async () => {
        if (args['create-only'] && args['if-match'] !== undefined)
          throw new Error('Choose either --create-only or --if-match')
        const remote = await target()
        const result = await uploadFile(
          args.source,
          options => remote.file(args.destination, options),
          args['create-only'] ? null : args['if-match']
        )
        console.log(args.json ? JSON.stringify(result) : `Uploaded ${args.destination}`)
      })
  })
  const download = defineCommand({
    meta: {
      name: 'file-download',
      description: 'Download a remote workspace file to a local path'
    },
    args: {
      source: { type: 'positional', required: true },
      destination: { type: 'positional', required: true },
      json
    },
    run: ({ args }) =>
      report(async () => {
        const response = await (await target()).file(args.source)
        const destination = resolve(args.destination),
          temporary = `${destination}.${crypto.randomUUID()}.tmp`
        await mkdir(dirname(destination), { recursive: true })
        try {
          await Bun.write(temporary, response)
          await rename(temporary, destination)
        } finally {
          await rm(temporary, { force: true })
        }
        console.log(
          args.json
            ? JSON.stringify({ ok: true, path: destination })
            : `Downloaded ${args.destination}`
        )
      })
  })
  const exec = defineCommand({
    meta: {
      name: 'exec',
      description: 'Run a shell command on the remote host, in this workspace'
    },
    args: { command: { type: 'positional', required: true }, json },
    run: ({ args }) =>
      report(async () => {
        const controller = new AbortController()
        const request = await target()
        const id = crypto.randomUUID()
        let cancellation: Promise<void> | undefined
        const interrupt = () => {
          cancellation ??= request
            .exec({
              method: 'POST',
              body: JSON.stringify({ cancel: id }),
              contentType: 'application/json',
              signal: AbortSignal.timeout(10_000)
            })
            .then(async response => {
              await response.body?.cancel()
            })
            .catch(() => {
              console.error('Could not confirm the remote command stopped')
            })
            .finally(() => controller.abort())
        }
        process.once('SIGINT', interrupt)
        try {
          const response = await request.exec({
            method: 'POST',
            body: JSON.stringify({ command: args.command, id }),
            contentType: 'application/json',
            signal: controller.signal
          })
          if (!response.body) throw new Error('Remote execution returned no stream')
          let pending = '',
            exit: number | undefined
          const decoder = new TextDecoder()
          for await (const chunk of response.body) {
            pending += decoder.decode(chunk, { stream: true })
            let end: number
            while ((end = pending.indexOf('\n')) !== -1) {
              const line = pending.slice(0, end)
              pending = pending.slice(end + 1)
              const event = execEvent.parse(JSON.parse(line))
              if (args.json) console.log(JSON.stringify(event))
              if (event.type === 'exit') exit = event.code
              else if (!args.json)
                (event.type === 'stdout' ? process.stdout : process.stderr).write(event.data)
            }
          }
          if (exit === undefined || pending)
            throw new Error(
              'Remote execution disconnected before the exit code; command may still have run'
            )
          process.exitCode = exit < 0 ? 1 : exit
        } catch (error) {
          if (!cancellation) throw error
        } finally {
          process.removeListener('SIGINT', interrupt)
          await cancellation
          if (cancellation) process.exitCode = 130
        }
      })
  })
  return {
    access,
    read,
    write,
    patch,
    stat,
    exec,
    'file-upload': upload,
    'file-download': download
  }
}
