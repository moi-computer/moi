import { handleFileRequest } from './file-request'
import { lstat } from 'node:fs/promises'

const [root, path, method, headers] = process.argv.slice(2)
const request = new Request('http://localhost/', {
  method,
  headers: JSON.parse(headers!),
  body: method === 'PUT' || method === 'PATCH' ? Bun.stdin.stream() : null
})
const response = (await lstat(root!)).isDirectory()
  ? await handleFileRequest(root!, path!, request)
  : Response.json({ error: 'Workspace unavailable' }, { status: 404 })
process.send!({ status: response.status, headers: response.headers.toJSON() })
if (response.body) {
  const writer = Bun.stdout.writer()
  for await (const chunk of response.body) {
    writer.write(chunk)
    await writer.flush()
  }
  await writer.end()
}
