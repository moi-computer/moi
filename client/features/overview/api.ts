import { useMemo } from 'react'

import { skipToken, useQuery } from '@tanstack/react-query'

import { requestJson } from '@/client/api/http'
import { WORKSPACE_RESOURCE_OPTIONS } from '@/client/api/query-options'
import { workspaceKeys } from '@/client/api/workspace-keys'
import { withDefaultWidgets } from '@/lib/default-widgets'
import type { WidgetInfo } from '@/lib/types'

export type WidgetsQuery = {
  data: WidgetInfo[]
  hasData: boolean
  isError: boolean
  isFetching: boolean
  refetch: () => void
}

export function useWidgets(workspaceId: string, apiBase: string | undefined): WidgetsQuery {
  const query = useQuery<WidgetInfo[]>({
    queryKey: workspaceKeys.widgets(workspaceId),
    queryFn: apiBase
      ? async ({ signal }) =>
          (await requestJson<{ widgets: WidgetInfo[] }>(`${apiBase}/widgets`, { signal })).widgets
      : skipToken,
    ...WORKSPACE_RESOURCE_OPTIONS
  })
  const widgets = useMemo(() => withDefaultWidgets(query.data ?? []), [query.data])

  return {
    data: widgets,
    hasData: query.data !== undefined,
    isError: query.isError,
    isFetching: query.isFetching,
    refetch: query.refetch
  }
}
