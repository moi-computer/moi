import { type QueryClient, queryOptions } from '@tanstack/react-query'
import { z } from 'zod'
import { requestJson } from '@/client/api/http'
import { isWorkspaceIcon } from '@/lib/workspace-icon'
import { workspaceThemeSchema } from '@/lib/workspace-theme-schema'
import type { WorkspaceIcon, WorkspaceLayoutResponse } from '@/lib/types'

const source = z.string().regex(/^(widget|view)\/[a-zA-Z0-9_-]+:[a-z0-9]+$/)
const workspaceDetailsSchema = z.object({
  name: z.string().min(1),
  icon: z.custom<WorkspaceIcon>(isWorkspaceIcon).optional(),
  theme: workspaceThemeSchema.optional(),
  thumbnails: z.array(source).max(3)
})
export type CachedWorkspaceDetails = z.infer<typeof workspaceDetailsSchema>
export const workspaceDetailsKey = (base: string) => ['remote-workspace-details', base] as const
// Keep the persisted key so existing browsers can reuse their saved workspace details.
const storageKey = (base: string) => 'moi:workspace-card:' + base

export function readCachedWorkspaceDetails(base: string): CachedWorkspaceDetails | undefined {
  try {
    return workspaceDetailsSchema.safeParse(
      JSON.parse(localStorage.getItem(storageKey(base)) ?? 'null')
    ).data
  } catch {
    return undefined
  }
}

function saveWorkspaceDetails(client: QueryClient, base: string, details: CachedWorkspaceDetails) {
  client.setQueryData(workspaceDetailsKey(base), details)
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

export async function refreshRemoteThumbnails(client: QueryClient, base: string) {
  // Loading the workspace list reads the HTTP cache. Only an owner read or capture refreshes images.
  const queryKey = ['remote-workspace-thumbnails', base]
  await client.cancelQueries({ queryKey, exact: true })
  await client
    .fetchQuery({
      queryKey,
      staleTime: 0,
      retry: false,
      queryFn: async ({ signal }) => {
        const result = await requestJson<{ preview: string[] }>(
          base + '/applet-thumbnails?preview=home',
          { signal }
        )
        const paths = z.array(source).max(3).parse(result.preview)
        await Promise.all(
          paths.map(async path => {
            const url = thumbnailUrl(base, path)
            const blob = await readImage(url, 'force-cache', signal)
            client.setQueryData(cachedImageOptions(url).queryKey, blob)
          })
        )
        signal.throwIfAborted()
        const details = client.getQueryData<CachedWorkspaceDetails>(workspaceDetailsKey(base))
        if (details) saveWorkspaceDetails(client, base, { ...details, thumbnails: paths })
        return paths
      }
    })
    .catch(() => {
      /* Keep the last successful preview. */
    })
}

export function rememberOwner(client: QueryClient, base: string, owner: WorkspaceLayoutResponse) {
  const previous =
    client.getQueryData<CachedWorkspaceDetails>(workspaceDetailsKey(base)) ??
    readCachedWorkspaceDetails(base)
  const details = {
    name: owner.name,
    icon: owner.icon,
    theme: owner.theme,
    thumbnails: previous?.thumbnails ?? []
  }
  saveWorkspaceDetails(client, base, details)
  void refreshRemoteThumbnails(client, base)
}
