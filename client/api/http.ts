import { isRecord } from '@/lib/collab/protocol'

export class HttpError extends Error {
  readonly status: number
  readonly machineState: string | null

  constructor(response: Response, message: string) {
    super(message)
    this.name = 'HttpError'
    this.status = response.status
    this.machineState =
      response.status === 503 && response.url.startsWith(`${globalThis.location?.origin}/api/`)
        ? response.headers.get('X-Moi-Machine-State')
        : null
  }
}

export function isNotFound(error: unknown) {
  return error instanceof HttpError && error.status === 404
}

export function jsonErrorMessage(body: unknown) {
  if (!isRecord(body)) return
  return [body.error, body.message].find(
    (value): value is string => typeof value === 'string' && value.trim().length > 0
  )
}

async function errorFrom(response: Response, fallback: string) {
  const detail = response.headers.get('content-type')?.includes('application/json')
    ? jsonErrorMessage(await response.json().catch(() => undefined))
    : await response.text()
  return new HttpError(response, detail || fallback)
}

export async function requestJson<T>(
  input: RequestInfo | URL,
  init?: RequestInit,
  error = 'Request failed'
) {
  const response = await fetch(input, init)
  if (!response.ok) throw await errorFrom(response, error)
  return response.json() as Promise<T>
}

export async function requestVoid(
  input: RequestInfo | URL,
  init?: RequestInit,
  error = 'Request failed'
) {
  const response = await fetch(input, init)
  if (!response.ok) throw await errorFrom(response, error)
}

export function jsonRequest(
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  body?: unknown
): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  }
}
