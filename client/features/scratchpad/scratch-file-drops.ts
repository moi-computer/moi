import { useEffect } from 'react'
import {
  type Editor,
  type TLAsset,
  type TLDefaultExternalContentHandlerOpts,
  type TLFilesExternalContent,
  type TLImageAsset,
  AssetRecordType,
  MediaHelpers,
  PngHelpers,
  Vec,
  containBoxSize,
  createShapesForAssets,
  defaultHandleExternalFileContent,
  getAssetInfo,
  notifyIfFileNotAllowed,
  sanitizeSvg,
  useEditor,
  useToasts,
  useTranslation
} from 'tldraw'
import { MAX_ASSET_BYTES } from '@/lib/scratchpad'

export const MAX_IMAGE_DIMENSION = 2048
const MAX_BUFFERED_BYTES = 1024 * 1024

function pngPixelRatio(header: ArrayBuffer) {
  const view = new DataView(header)
  if (!PngHelpers.isPng(view, 0)) return 1
  for (let offset = 8; offset + 8 <= header.byteLength; offset += view.getUint32(offset) + 12) {
    const type = PngHelpers.getChunkType(view, offset + 4)
    if (type === 'IDAT' || type === 'IEND') break
    if (type !== 'pHYs' || offset + 17 > header.byteLength) continue
    const { ppux, ppuy, unit } = PngHelpers.parsePhys(view, offset + 8)
    if (unit !== 1 || ppux !== ppuy) break
    const dpi = Math.round(ppux * 0.0254)
    for (const base of [96, 72]) {
      if (dpi > base && dpi % base === 0) return dpi / base
    }
    break
  }
  return 1
}

async function largeImage(editor: Editor, file: File): Promise<TLImageAsset> {
  const { w, h } = await MediaHelpers.usingObjectURL(file, url =>
    MediaHelpers.getImageAndDimensions(url, editor.getContainer().ownerDocument)
  )
  const header = file.slice(0, file.type === 'image/png' ? MAX_BUFFERED_BYTES : 32, file.type)
  const pixelRatio = file.type === 'image/png' ? pngPixelRatio(await header.arrayBuffer()) : 1
  const size = { w: Math.ceil(w / pixelRatio), h: Math.ceil(h / pixelRatio) }
  const bounds = { w: MAX_IMAGE_DIMENSION, h: MAX_IMAGE_DIMENSION }
  const isAnimated =
    file.type === 'image/gif' ||
    file.type === 'image/apng' ||
    (await MediaHelpers.isAnimated(header))
  return {
    id: AssetRecordType.createId(),
    type: 'image',
    typeName: 'asset',
    meta: {},
    props: {
      name: file.name,
      src: '',
      fileSize: file.size,
      mimeType: file.type,
      isAnimated,
      ...(pixelRatio > 1 && { pixelRatio }),
      ...(MediaHelpers.isStaticImageType(file.type) ? containBoxSize(size, bounds) : size)
    }
  }
}

export async function dropScratchFiles(
  editor: Editor,
  content: TLFilesExternalContent,
  options: TLDefaultExternalContentHandlerOpts
) {
  const { files, point } = content
  if (
    files.length > editor.options.maxFilesAtOnce ||
    files.every(f => f.size <= MAX_BUFFERED_BYTES)
  ) {
    return defaultHandleExternalFileContent(editor, content, options)
  }

  const position = Vec.From(
    point ??
      (editor.inputs.getShiftKey()
        ? editor.inputs.getCurrentPagePoint()
        : editor.getViewportPageBounds().center)
  )
  const failed = () =>
    options.toasts.addToast({ title: options.msg('assets.files.upload-failed'), severity: 'error' })
  const pending: { file: File; asset: TLAsset }[] = []
  for (const original of files) {
    if (!notifyIfFileNotAllowed(editor, original, options)) continue
    try {
      let file = original
      if (file.type === 'image/svg+xml') {
        const safe = sanitizeSvg(await file.text())
        if (!safe) throw new Error('Invalid SVG')
        file = new File([safe], file.name, { type: file.type, lastModified: file.lastModified })
        if (!notifyIfFileNotAllowed(editor, file, options)) continue
      }
      const asset =
        file.size > MAX_BUFFERED_BYTES &&
        file.type.startsWith('image/') &&
        file.type !== 'image/svg+xml'
          ? await largeImage(editor, file)
          : await getAssetInfo(editor, file, AssetRecordType.createId())
      if (!asset) continue
      if (asset.type === 'image') editor.createTemporaryAssetPreview(asset.id, file)
      pending.push({ file, asset })
    } catch {
      failed()
    }
  }

  await createShapesForAssets(
    editor,
    pending.map(item => item.asset),
    position
  )
  await Promise.all(
    pending.map(async ({ asset, file }) => {
      if (!editor.getAsset(asset.id)) return
      try {
        const { src, meta } = await editor.uploadAsset(asset, file)
        if (!editor.getAsset(asset.id)) return
        editor.updateAssets([
          { ...asset, props: { ...asset.props, src }, meta: { ...asset.meta, ...meta } }
        ])
      } catch {
        failed()
        editor.deleteAssets([asset.id])
      }
    })
  )
}

export function ScratchFileDrops() {
  const editor = useEditor()
  const toasts = useToasts()
  const msg = useTranslation()
  useEffect(() => {
    editor.registerExternalContentHandler('files', content =>
      dropScratchFiles(editor, content, { toasts, msg, maxAssetSize: MAX_ASSET_BYTES })
    )
    return () => {
      editor.registerExternalContentHandler('files', null)
    }
  }, [editor, toasts, msg])
  return null
}
