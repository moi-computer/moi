import { type QueryClient, queryOptions, skipToken } from '@tanstack/react-query'
import { z } from 'zod'
import { isWorkspaceIcon } from '@/lib/workspace-icon'
import { HOME_THUMBNAIL_LIMIT } from '@/lib/workspace-layout'
import { workspaceThemeSchema } from '@/lib/workspace-theme-schema'
import type { WorkspaceIcon, WorkspacePreview } from '@/lib/types'

const thumbnailPaths = z
  .array(z.string().regex(/^(widget|view)\/[a-zA-Z0-9_-]+:[a-z0-9]+$/))
  .max(HOME_THUMBNAIL_LIMIT)
const workspaceDetailsSchema = z.object({
  name: z.string().min(1),
  icon: z.custom<WorkspaceIcon>(isWorkspaceIcon).optional(),
  theme: workspaceThemeSchema.optional()
})
type WorkspaceDetails = z.infer<typeof workspaceDetailsSchema>
type RememberedWorkspace = WorkspaceDetails & { preview?: WorkspacePreview }
export const remoteDetails = queryOptions({
  queryKey: ['remote-workspace-details'],
  queryFn: skipToken,
  gcTime: Infinity,
  initialData: () => new Map<string, RememberedWorkspace>()
})
// Keep the persisted key so existing browsers can reuse their saved workspace details.
const storageKey = (base: string) => 'moi:workspace-card:' + base

export function readCachedWorkspaceDetails(
  base: string,
  known?: Map<string, RememberedWorkspace>
): RememberedWorkspace | undefined {
  const current = known?.get(base)
  if (current) return current
  try {
    return workspaceDetailsSchema.safeParse(
      JSON.parse(localStorage.getItem(storageKey(base)) ?? 'null')
    ).data
  } catch {
    return undefined
  }
}

async function loadThumbnail(url: string) {
  // The path carries the image's content version, so the browser's own copy
  // answers this until the thumbnail actually changes.
  const response = await fetch(url, { mode: 'same-origin' })
  const type = response.headers.get('content-type')
  if (!response.ok || !type?.startsWith('image/')) throw new Error('Thumbnail unavailable')
  const bytes = new Uint8Array(await response.arrayBuffer())
  return `data:${type};base64,${bytes.toBase64()}`
}

export async function rememberOwner(
  client: QueryClient,
  base: string,
  { name, icon, theme }: WorkspaceDetails,
  paths: string[] | undefined
) {
  const details = { name, icon, theme }
  const fresh = thumbnailPaths.safeParse(paths).data
  const previous = client.getQueryData(remoteDetails.queryKey)?.get(base)
  const entry = { ...details, preview: fresh?.length === 0 ? undefined : previous?.preview }
  client.setQueryData(remoteDetails.queryKey, current => new Map(current).set(base, entry))
  try {
    localStorage.setItem(storageKey(base), JSON.stringify(details))
  } catch {
    // The live row still works when browser storage is unavailable.
  }
  if (!fresh?.length) return

  try {
    const thumbnails = await Promise.all(
      fresh.map(path => loadThumbnail(base + '/applet-thumbnails/' + path))
    )
    // An older download can finish after the next owner read.
    client.setQueryData(remoteDetails.queryKey, current =>
      current?.get(base) === entry
        ? new Map(current).set(base, { ...details, preview: { thumbnails } })
        : current
    )
  } catch {
    // The last complete preview stays available for this session.
  }
}
