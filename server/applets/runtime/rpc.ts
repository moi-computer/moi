import { parse, stringify } from 'devalue'

import { APPLET_API_BASE_SENTINEL } from '../api-base'

export function rpc(module: string, name: string) {
  return async (...args: unknown[]): Promise<unknown> => {
    const files: File[] = []
    const encoded = stringify(args, {
      MoiFile: value => value instanceof File && String(files.push(value) - 1)
    })
    let body: FormData | string = encoded
    if (files.length) {
      body = new FormData()
      body.append('args', encoded)
      body.append(
        'metadata',
        JSON.stringify(
          files.map(({ name, type, lastModified }) => ({
            name,
            type,
            lastModified
          }))
        )
      )
      for (const [index, file] of files.entries()) body.append(`file-${index}`, file, 'upload')
    }
    const res = await fetch(APPLET_API_BASE_SENTINEL + '/rpc/' + module + '/' + name, {
      method: 'POST',
      headers: typeof body === 'string' ? { 'Content-Type': 'application/json' } : undefined,
      body
    })
    if (!res.ok) throw new Error(await res.text())
    return parse(await res.text())
  }
}
