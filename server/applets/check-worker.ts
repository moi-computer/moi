import type { AppletSelector } from '@/lib/applet-selector'
import { checkApplets } from './typecheck'

const [root, environment, only] = process.argv.slice(2)
const result = await checkApplets(
  root,
  (only || undefined) as AppletSelector | undefined,
  environment === 'cloud'
)
await Bun.write(Bun.stdout, JSON.stringify(result))
