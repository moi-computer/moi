import { WorkspaceFolder } from '@/client/components/shared/workspace-folder'
import { cn } from '@/client/lib/cn'
import { getWorkspaceThemeStyle } from '@/client/runtime/workspace-theme'
import type { WorkspacePreview as Preview, WorkspaceTheme } from '@/lib/types'

type WorkspacePreviewProps = {
  preview?: Preview
  theme?: WorkspaceTheme
}

// Bottom-to-top treatment for up to three applet thumbnails. The frame stays
// opaque while only the image fades.
const THUMBNAIL_STYLES = [
  {
    frame: cn(
      '-translate-x-3 translate-y-3 -rotate-6',
      'group-focus-within:translate-y-2 group-hover:translate-y-2'
    ),
    img: 'opacity-40'
  },
  {
    frame: cn(
      'translate-x-3 translate-y-2 rotate-5',
      'group-focus-within:translate-y-1 group-hover:translate-y-1'
    ),
    img: 'opacity-50'
  },
  {
    frame: cn(
      '-translate-x-1 translate-y-1 -rotate-2',
      'group-focus-within:-translate-y-2 group-hover:-translate-y-2'
    ),
    img: 'opacity-100'
  }
] as const

export function WorkspacePreview({ preview, theme }: WorkspacePreviewProps) {
  const thumbnails = preview ? [...preview.thumbnails].reverse() : []
  const slots = THUMBNAIL_STYLES.slice(THUMBNAIL_STYLES.length - thumbnails.length)
  const firstUserMessage = preview?.firstUserMessage
  const themeStyle = getWorkspaceThemeStyle(theme)

  return (
    <WorkspaceFolder theme={theme}>
      {thumbnails.map((src, index) => (
        <span
          key={src}
          className={cn(
            'absolute inset-x-0 top-[12%] mx-auto w-32 max-w-[72%] overflow-hidden rounded-[calc(var(--radius-2xl)*0.4)] bg-background shadow-xs squircle',
            'animate-in duration-300 ease-out fade-in',
            slots[index].frame
          )}
        >
          <img
            src={src}
            alt=""
            loading="lazy"
            className={cn(
              'block max-h-32 min-h-16 w-full object-cover object-top-left',
              slots[index].img
            )}
          />
        </span>
      ))}

      {thumbnails.length === 0 && firstUserMessage && (
        <span className="absolute inset-x-[12%] top-[22%] flex justify-end">
          <span
            aria-hidden="true"
            style={themeStyle}
            className={cn(
              'w-max max-w-40 origin-center rounded-lg bg-card px-3 py-2 font-sans shadow-xs',
              'animate-in transition-transform duration-300 ease-out fade-in',
              '-translate-x-1 translate-y-1 -rotate-2',
              'group-focus-within:translate-y-0.5 group-hover:translate-y-0.5'
            )}
          >
            <span className="line-clamp-3 text-sm leading-normal whitespace-normal">
              {firstUserMessage}
            </span>
          </span>
        </span>
      )}
    </WorkspaceFolder>
  )
}
