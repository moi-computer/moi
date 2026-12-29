import { handleFileRequest } from './file-request'
import { lstat } from 'node:fs/promises'
import { OperationError } from './files'

const [root, path, method, headers] = process.argv.slice(2)
const controller = new AbortController()
const complete = Promise.withResolvers<number>()
function cancel() {
  controller.abort(new OperationError('Incomplete upload'))
  complete.resolve(-1)
}
process.on('message', message => {
  if (typeof message === 'number') complete.resolve(message)
  else cancel()
})
process.once('disconnect', cancel)

function requestBody() {
  let bytes = 0
  return Bun.stdin.stream().pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, stream) {
        bytes += chunk.byteLength
        stream.enqueue(chunk)
      },
      async flush() {
        if ((await complete.promise) !== bytes) throw new OperationError('Incomplete upload')
        controller.signal.throwIfAborted()
      }
    })
  )
}
const request = new Request('http://localhost/', {
  method,
  headers: JSON.parse(headers!),
  signal: controller.signal,
  body: method === 'PUT' || method === 'PATCH' ? requestBody() : null
})
const response = (await lstat(root!)).isDirectory()
  ? await handleFileRequest(root!, path!, request)
  : Response.json({ error: 'Workspace unavailable' }, { status: 404 })
if (process.connected)
  process.send!({ status: response.status, headers: response.headers.toJSON() })
process.disconnect?.()
if (response.body) {
  const writer = Bun.stdout.writer()
  try {
    for await (const chunk of response.body) {
      writer.write(chunk)
      await writer.flush()
    }
    await writer.end()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPIPE') throw error
  }
}
