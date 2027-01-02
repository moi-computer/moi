import { expect, spyOn, test } from 'bun:test'
import {
  type Editor,
  type TLAsset,
  type TLAssetId,
  type TLUiToast,
  MediaHelpers,
  atom
} from 'tldraw'
import { dropScratchFiles } from './scratch-file-drops'

test('large raster drops probe only headers and upload the original files with preview IDs', async () => {
  const data = new Uint8Array(2_000_000)
  data.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 9, 112, 72, 89, 115])
  const view = new DataView(data.buffer)
  view.setUint32(16, 7559)
  view.setUint32(20, 7559)
  view.setUint8(24, 1)
  const files = ['png', 'gif', 'apng', 'avif', 'webp', 'jpeg'].map(
    format => new File([data], `example.${format}`, { type: `image/${format}` })
  )
  const oversized = new File([], 'oversized.png', { type: 'image/png' })
  Object.defineProperty(oversized, 'size', { value: 100_000_001 })
  const errors: string[] = []
  const previews = new Map<TLAssetId, File>()
  const assets = new Map<TLAssetId, TLAsset>()
  const uploads: File[] = []
  const save = (records: TLAsset[]) => records.forEach(asset => assets.set(asset.id, asset))
  const run = (action: () => void) => action()
  const editor = {
    options: { maxFilesAtOnce: 10 },
    getContainer: () => ({}),
    getAssetUtilForMimeType: () => ({}),
    createTemporaryAssetPreview: (id: TLAssetId, file: File) => previews.set(id, file),
    getShapeUtilForAssetType: () => ({}),
    run,
    store: { atomic: run },
    canCreateShapes: () => true,
    createShapes: () => ({ select() {} }),
    getViewportPageBounds: () => ({}),
    getSelectionPageBounds: () => undefined,
    getAsset: (id: TLAssetId) => assets.get(id),
    createAssets: save,
    updateAssets: save,
    uploadAsset: (asset: TLAsset, file: File) => {
      if (previews.get(asset.id) === file) uploads.push(file)
      return { src: `asset:${file.name}` }
    }
  } as unknown as Editor

  const decode = spyOn(MediaHelpers, 'getImageAndDimensions').mockResolvedValue({
    w: 3200,
    h: 1600,
    image: {} as HTMLImageElement
  })
  const reads = spyOn(Blob.prototype, 'arrayBuffer')
  try {
    await dropScratchFiles(
      editor,
      { type: 'files', point: { x: 0, y: 0 }, files: [oversized, ...files] },
      {
        maxAssetSize: 100_000_000,
        msg: id => id,
        toasts: {
          toasts: atom<TLUiToast[]>('toasts', []),
          addToast: toast => {
            errors.push(String(toast.title))
            return 'toast'
          },
          removeToast: id => id,
          clearToasts() {}
        }
      }
    )
    expect(errors).toEqual(['assets.files.size-too-big'])
    expect(decode).toHaveBeenCalledTimes(files.length)
    expect(uploads).toHaveLength(files.length)
    uploads.forEach((file, index) => expect(file).toBe(files[index]))
    expect(reads.mock.contexts.length).toBeGreaterThan(0)
    for (const blob of reads.mock.contexts) {
      expect(blob).toBeInstanceOf(Blob)
      if (blob instanceof Blob) expect(blob.size).toBeLessThanOrEqual(1_048_576)
    }
    const records = [...assets.values()]
    expect(records[0]?.props).toMatchObject({
      src: 'asset:example.png',
      pixelRatio: 2,
      w: 1600,
      h: 800
    })
    expect(records.at(-1)?.props).toMatchObject({ src: 'asset:example.jpeg', w: 2048, h: 1024 })
  } finally {
    reads.mockRestore()
    decode.mockRestore()
  }
})
