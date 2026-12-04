import { type QueryClient, queryOptions } from '@tanstack/react-query'
import { z } from 'zod'
import { requestJson } from '@/client/api/http'
import { isWorkspaceIcon } from '@/lib/workspace-icon'
import { workspaceThemeSchema } from '@/lib/workspace-theme-schema'
import type { WorkspaceIcon, WorkspaceLayoutResponse } from '@/lib/types'

const source = z.string().regex(/^(widget|view)\/[a-zA-Z0-9_-]+:[a-z0-9]+$/)
const cardSchema = z.object({
  name: z.string().min(1),
  icon: z.custom<WorkspaceIcon>(isWorkspaceIcon).optional(),
  theme: workspaceThemeSchema.optional(),
  thumbnails: z.array(source).max(3)
})
export type WorkspaceCardDetails = z.infer<typeof cardSchema>
export const cardKey = (base: string) => ['workspace-card', base] as const
const storageKey = (base: string) => 'moi:workspace-card:' + base

export function readCard(base: string): WorkspaceCardDetails | undefined {
  try {
    return cardSchema.safeParse(JSON.parse(localStorage.getItem(storageKey(base)) ?? 'null')).data
  } catch {
    return undefined
  }
}

function saveCard(client: QueryClient, base: string, card: WorkspaceCardDetails) {
  client.setQueryData(cardKey(base), card)
  try {
    localStorage.setItem(storageKey(base), JSON.stringify(card))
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
    queryKey: ['workspace-card-image', url],
    queryFn: ({ signal }) => readImage(url, 'only-if-cached', signal),
    retry: false,
    staleTime: Infinity
  })

export async function refreshCardThumbnails(client: QueryClient, base: string) {
  // Only an owner read or capture starts a network refresh. Rendering a warm
  // card can read the HTTP cache, even when the owner is asleep.
  const queryKey = ['workspace-card-thumbnails', base]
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
        const card = client.getQueryData<WorkspaceCardDetails>(cardKey(base))
        if (card) saveCard(client, base, { ...card, thumbnails: paths })
        return paths
      }
    })
    .catch(() => {
      /* Keep the last successful preview. */
    })
}

export function rememberOwner(client: QueryClient, base: string, owner: WorkspaceLayoutResponse) {
  const previous = client.getQueryData<WorkspaceCardDetails>(cardKey(base)) ?? readCard(base)
  const card = {
    name: owner.name,
    icon: owner.icon,
    theme: owner.theme,
    thumbnails: previous?.thumbnails ?? []
  }
  saveCard(client, base, card)
  void refreshCardThumbnails(client, base)
}
