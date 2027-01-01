import { useMemo } from 'react'
import { useMediaQuery } from '@base-ui/react/unstable-use-media-query'

export function useMobile() {
  const sm = useMemo(
    () => getComputedStyle(document.documentElement).getPropertyValue('--breakpoint-sm').trim(),
    []
  )
  return useMediaQuery(`(width < ${sm})`, {})
}
