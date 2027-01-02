import { z } from 'zod'
import { access, constants } from 'node:fs/promises'
import { handleUpload } from './upload'
import {
  applyUnifiedPatch,
  OperationError,
  workerAccess,
  workspaceFile,
  writeWorkspaceFile
} from './files'

const patchSchema = z
  .object({
    patch: z
      .string()
      .min(1)
      .max(4 * 1024 * 1024)
  })
  .strict()

export async function handleFileRequest(root: string, path: string, request: Request) {
  try {
    if (request.method === 'POST') return Response.json(await workerAccess(root, path))
    if (request.method === 'GET' || request.method === 'HEAD') {
      const target = await workspaceFile(root, path)
      await access(target, constants.R_OK)
      const file = Bun.file(target)
      const size = (await file.stat()).size
      const body = request.method === 'HEAD' ? null : file
      return new Response(body, {
        headers: {
          'content-type': file.type,
          'content-length': String(size),
          'cache-control': 'no-store'
        }
      })
    }
    if (request.method === 'PUT')
      return Response.json(
        await writeWorkspaceFile(
          root,
          path,
          request.body ?? new Blob([]).stream(),
          undefined,
          undefined,
          request.headers.has('content-length')
            ? Number(request.headers.get('content-length'))
            : undefined,
          request.signal
        )
      )
    if (request.method === 'PATCH') {
      if (request.headers.get('content-type') === 'application/vnd.moi.upload')
        return await handleUpload(root, path, request)
      const { patch } = patchSchema.parse(await request.json())
      return Response.json(
        await writeWorkspaceFile(
          root,
          path,
          new ReadableStream(),
          source => applyUnifiedPatch(source, patch),
          undefined,
          undefined,
          request.signal
        )
      )
    }
    throw new OperationError('Method not allowed', 405)
  } catch (error) {
    if (request.signal.aborted)
      return Response.json({ error: 'Incomplete upload' }, { status: 400 })
    if (error instanceof OperationError)
      return Response.json({ error: error.message }, { status: error.status })
    if (error instanceof SyntaxError || error instanceof z.ZodError)
      return Response.json({ error: 'Invalid operation request' }, { status: 400 })
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EACCES' || code === 'EPERM')
      return Response.json({ error: 'Worker access denied' }, { status: 403 })
    throw error
  }
}
