// `If-None-Match` against the validator we would send. A plain string compare
// misses what a proxy does to the header on the way: Cloudflare (and most CDNs)
// turn a strong ETag into a weak one (`W/"…"`) whenever they compress the
// body, and the browser echoes that weak form back. RFC 9110 §13.1.2 asks for
// the weak comparison here anyway: the opaque tags match, `W/` ignored.
export function etagMatches(ifNoneMatch: string | null | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false
  const opaque = (value: string) => value.trim().replace(/^W\//, '')
  const current = opaque(etag)
  return ifNoneMatch.split(',').some(candidate => {
    const tag = opaque(candidate)
    return tag === '*' || tag === current
  })
}
