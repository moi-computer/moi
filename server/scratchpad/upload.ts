import { make } from 'multipasta'
import { z } from 'zod'
import { handleUpload } from '../operations/upload'
import { MAX_ASSET_BYTES } from '@/lib/scratchpad'
import type { ScratchOp } from '@/lib/types'
import { AssetTooLarge, storeScratchpadAsset, withStagedAsset } from './assets'
import { executeScratchOp } from './executor'

const imageEdit = z.object({
  kind: z.literal('add-image'),
  name: z.string(),
  path: z.string(),
  x: z.number(),
  y: z.number(),
  quality: z.enum(['lo', 'hi']).optional()
})

export function uploadImageFrame(root: string, id: string, request: Request) {
  return handleUpload(
    root,
    (edit, staged) => executeScratchOp(root, id, imageEdit.parse(edit), staged),
    request
  )
}

async function* readUpload(request: Request, limit: number) {
  const length = request.headers.get('content-length')
  if (length && Number(length) > limit) throw new AssetTooLarge()
  if (!request.body) throw new Error('Empty body')
  const reader = request.body.getReader()
  const cancel = () => void reader.cancel().catch(() => {})
  request.signal.addEventListener('abort', cancel, { once: true })
  let size = 0
  let stalled = false
  try {
    while (true) {
      request.signal.throwIfAborted()
      const timer = setTimeout(() => {
        stalled = true
        cancel()
      }, 60_000)
      const { done, value } = await reader.read().finally(() => clearTimeout(timer))
      request.signal.throwIfAborted()
      if (stalled) throw new Error('Upload timed out')
      if (done) break
      size += value.byteLength
      if (size > limit) throw new AssetTooLarge()
      const blockSize = 128 * 1024
      for (let offset = 0; offset < value.byteLength; offset += blockSize) {
        yield value.subarray(offset, offset + blockSize)
      }
    }
    if (length && Number(length) !== size) throw new Error('Incomplete upload')
  } finally {
    request.signal.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

export function uploadScratchpadAsset(workspacePath: string, request: Request) {
  const mimeType = request.headers.get('content-type') ?? 'application/octet-stream'
  return storeScratchpadAsset(workspacePath, readUpload(request, MAX_ASSET_BYTES), mimeType)
}

export function uploadScratchpadEdit(workspacePath: string, workspaceId: string, request: Request) {
  let op: ScratchOp | undefined
  let image = false
  let complete = false
  const chunks: Uint8Array[] = []
  const parser = make({
    headers: { 'content-type': request.headers.get('content-type') ?? '' },
    maxParts: 2,
    maxFieldSize: 1_000_000,
    onField({ name }, value) {
      if (name !== 'op' || op) throw new Error('Invalid scratchpad edit')
      op = JSON.parse(new TextDecoder().decode(value))
    },
    onFile({ name, filename }) {
      if (name !== 'image' || image || !filename) throw new Error('Invalid image field')
      image = true
      return chunk => {
        if (chunk) chunks.push(chunk)
      }
    },
    onDone() {
      complete = true
    },
    onError() {
      throw new Error('Invalid scratchpad form')
    }
  })
  async function* imageBytes() {
    const closingBoundaryBytes = 128
    let tail = Buffer.alloc(0)
    for await (const chunk of readUpload(request, MAX_ASSET_BYTES + 1_048_576)) {
      const input = Buffer.concat([tail, chunk])
      if (input.length > closingBoundaryBytes)
        parser.write(input.subarray(0, -closingBoundaryBytes))
      tail = input.subarray(-closingBoundaryBytes)
      yield* chunks
      chunks.length = 0
    }
    parser.write(tail)
    parser.end()
    yield* chunks
  }
  return withStagedAsset(workspacePath, imageBytes(), async asset => {
    if (!complete || !op || typeof op.kind !== 'string') throw new Error('Invalid scratchpad edit')
    if (op.kind === 'add-image' && !asset) throw new Error('Image file is required')
    return executeScratchOp(workspacePath, workspaceId, op, asset?.path)
  })
}
