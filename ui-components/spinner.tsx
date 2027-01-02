type SpinnerProps = Omit<React.ComponentProps<'svg'>, 'stroke'> & {
  size?: number | string
  stroke?: number | string
  title?: string
}

function Spinner({
  size = 16,
  stroke = 1.75,
  strokeWidth = stroke,
  color = 'currentColor',
  title,
  children,
  ...props
}: SpinnerProps) {
  return (
    <svg
      data-slot="spinner"
      role="status"
      aria-label="Loading"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      {title && <title>{title}</title>}
      {/* Animate the inherited offset so the path can opt out for reduced motion. */}
      <animate
        attributeName="stroke-dashoffset"
        from="0"
        to="-100"
        dur="1.5s"
        repeatCount="indefinite"
      />
      <path
        d="M12 3H21V21H3V3Z"
        pathLength="100"
        strokeDasharray="60 40"
        className="motion-reduce:[stroke-dashoffset:0]"
      />
      {children}
    </svg>
  )
}

export { Spinner }
