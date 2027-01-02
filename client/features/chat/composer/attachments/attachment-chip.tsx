import type { ComponentPropsWithRef } from 'react'
import {
  IconLayoutGridAdd,
  IconScribble,
  IconTextScan2,
  IconX,
  type TablerIcon
} from '@tabler/icons-react'
import { Spinner } from '@/client/components/ui/spinner'
import { Button } from '@/client/components/ui/button'
import { cn } from '@/client/lib/cn'
import type { AttachmentIconId } from '@/lib/types'

const attachmentIcons = {
  'layout-grid-add': IconLayoutGridAdd,
  scribble: IconScribble,
  default: IconTextScan2
} satisfies Record<AttachmentIconId, TablerIcon>

type AttachmentChipProps = ComponentPropsWithRef<'div'> & {
  label: string
  icon?: AttachmentIconId
  onRemove?: () => void
  previewUrl?: string
  loading?: boolean
}

// Two layouts share one frame: a labelled chip or an image thumbnail.
// Upload status is an overlay; it doesn't introduce another layout.
export function AttachmentChip({
  label,
  icon,
  onRemove,
  previewUrl,
  loading,
  className,
  children,
  ...props
}: AttachmentChipProps) {
  return (
    <div
      {...props}
      className={cn(
        'group relative flex max-w-full min-w-0 cursor-default items-center rounded-md bg-background text-sm whitespace-nowrap text-foreground ring-1 ring-border outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
        previewUrl ? 'size-14 overflow-hidden' : 'h-7 pr-2 pl-0.5',
        className
      )}
    >
      {loading && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/70">
          <Spinner className="text-muted-foreground" />
        </div>
      )}
      {previewUrl ? (
        <ImageChipContent label={label} previewUrl={previewUrl} onRemove={onRemove} />
      ) : (
        <LabelChipContent label={label} icon={icon} onRemove={onRemove} />
      )}
      {children}
    </div>
  )
}

type LabelChipContentProps = Pick<AttachmentChipProps, 'label' | 'icon' | 'onRemove'>

function LabelChipContent({ label, icon = 'default', onRemove }: LabelChipContentProps) {
  const Icon = Object.hasOwn(attachmentIcons, icon)
    ? attachmentIcons[icon]
    : attachmentIcons.default
  return (
    <>
      {onRemove ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onRemove}
          aria-label={`Remove ${label}`}
          className="size-6 shrink-0 hover:bg-transparent hover:text-current"
        >
          <Icon stroke={1.75} className="group-focus-within:hidden group-hover:hidden" />
          <IconX stroke={1.75} className="hidden group-focus-within:block group-hover:block" />
        </Button>
      ) : (
        <span className="flex size-6 shrink-0 items-center justify-center">
          <Icon size={16} stroke={1.75} />
        </span>
      )}
      <span className="truncate">{label}</span>
    </>
  )
}

type ImageChipContentProps = Pick<AttachmentChipProps, 'label' | 'onRemove'> & {
  previewUrl: string
}

function ImageChipContent({ label, previewUrl, onRemove }: ImageChipContentProps) {
  return (
    <>
      <img src={previewUrl} alt={label} className="size-full object-cover" />
      {onRemove && (
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          onClick={onRemove}
          aria-label={`Remove ${label}`}
          className="absolute top-1 right-1 size-4 rounded-xs border-0 opacity-0 shadow-xs transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [&_svg]:size-3"
        >
          <IconX stroke={1.75} />
        </Button>
      )}
    </>
  )
}
