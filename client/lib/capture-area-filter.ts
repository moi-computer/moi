// Leave some room for shadows at the edge of the frame.
export const CAPTURE_AREA_PAD_PX = 100

type CaptureRect = Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right' | 'width' | 'height'>

type CaptureRectSource = { getBoundingClientRect: () => CaptureRect }

// Skipping a node skips its whole subtree, including any positioned descendants
// that reach back into the frame. This keeps long lists cheap to clone.
export function captureAreaFilter(
  root: CaptureRectSource,
  { restoreScrollPosition = false }: { restoreScrollPosition?: boolean } = {}
): (node: Node) => boolean {
  const frame = root.getBoundingClientRect()
  // modern-screenshot reapplies the original scroll offsets. Removing earlier
  // rows or columns would shift the visible content a second time.
  const top = restoreScrollPosition ? -Infinity : frame.top - CAPTURE_AREA_PAD_PX
  const left = restoreScrollPosition ? -Infinity : frame.left - CAPTURE_AREA_PAD_PX
  const bottom = frame.bottom + CAPTURE_AREA_PAD_PX
  const right = frame.right + CAPTURE_AREA_PAD_PX
  return node => {
    if (node.nodeType !== 1) return true
    const element = node as Element
    const rect = element.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) {
      // Zero-size wrappers such as display: contents can have visible children.
      const display = element.ownerDocument?.defaultView?.getComputedStyle(element).display
      return display !== 'none'
    }
    return rect.bottom > top && rect.top < bottom && rect.right > left && rect.left < right
  }
}
