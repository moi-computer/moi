import { type QueryClient, queryOptions, skipToken } from '@tanstack/react-query'
import { z } from 'zod'
import { isWorkspaceIcon } from '@/lib/workspace-icon'
import { workspaceThemeSchema } from '@/lib/workspace-theme-schema'
import type { WorkspaceIcon } from '@/lib/types'

const thumbnailPaths = z.array(z.string().regex(/^(widget|view)\/[a-zA-Z0-9_-]+:[a-z0-9]+$/)).max(3)
const workspaceDetailsSchema = z.object({
  name: z.string().min(1),
  icon: z.custom<WorkspaceIcon>(isWorkspaceIcon).optional(),
  theme: workspaceThemeSchema.optional(),
  thumbnails: thumbnailPaths
})
export type CachedWorkspaceDetails = z.infer<typeof workspaceDetailsSchema>
export const remoteDetails = queryOptions({
  queryKey: ['remote-workspace-details'],
  queryFn: skipToken,
  initialData: () => new Map<string, CachedWorkspaceDetails>()
})
// Keep the persisted key so existing browsers can reuse their saved workspace details.
const storageKey = (base: string) => 'moi:workspace-card:' + base

export function readCachedWorkspaceDetails(
  base: string,
  known?: Map<string, CachedWorkspaceDetails>
) {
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

function saveWorkspaceDetails(client: QueryClient, base: string, details: CachedWorkspaceDetails) {
  client.setQueryData(remoteDetails.queryKey, current => new Map(current).set(base, details))
  try {
    localStorage.setItem(storageKey(base), JSON.stringify(details))
  } catch {
    // The live row still works when browser storage is unavailable.
  }
}

export const thumbnailUrl = (base: string, path: string) => base + '/applet-thumbnails/' + path

async function readImage(url: string, cache: RequestCache, signal?: AbortSignal) {
  const response = await fetch(url, { mode: 'same-origin', cache, signal })
  if (!response.ok || !response.headers.get('content-type')?.startsWith('image/'))
    throw new Error('Thumbnail unavailable')
  return response.blob()
}

export const cachedImageOptions = (url: string) =>
  queryOptions({
    queryKey: ['remote-workspace-image', url],
    queryFn: ({ signal }) => readImage(url, 'only-if-cached', signal),
    retry: false,
    staleTime: Infinity
  })

export async function rememberOwner(
  client: QueryClient,
  base: string,
  owner: Pick<CachedWorkspaceDetails, 'name' | 'icon' | 'theme'>,
  paths: string[] | undefined
) {
  const previous = readCachedWorkspaceDetails(base, client.getQueryData(remoteDetails.queryKey))
  const { name, icon, theme } = owner
  const fresh = thumbnailPaths.safeParse(paths).data
  const details = {
    name,
    icon,
    theme,
    thumbnails: fresh?.length === 0 ? [] : (previous?.thumbnails ?? [])
  }
  saveWorkspaceDetails(client, base, details)
  if (!fresh?.length) return

  try {
    await Promise.all(
      fresh.map(async path => {
        const url = thumbnailUrl(base, path)
        const blob = await readImage(url, 'force-cache')
        client.setQueryData(cachedImageOptions(url).queryKey, blob)
      })
    )
    // An older download can finish after the next owner read.
    if (client.getQueryData(remoteDetails.queryKey)?.get(base) === details)
      saveWorkspaceDetails(client, base, { ...details, thumbnails: fresh })
  } catch {
    // The last complete preview stays available.
  }
}
