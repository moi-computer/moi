import dot from '@/client/assets/agents/dot.png'
import duet from '@/client/assets/agents/duet.png'
import grokBot from '@/client/assets/agents/grok-bot.png'
import instinct from '@/client/assets/agents/instinct.png'
import muse from '@/client/assets/agents/muse.png'
import claude from '@/client/assets/claude.svg'
import chatgpt from '@/client/assets/openai.svg'
import { agentClientPattern } from '@/lib/ids'

const icons: Record<string, string> = {
  chatgpt,
  claude,
  dot,
  duet,
  'grok-bot': grokBot,
  instinct,
  muse
}

export function agentIcon(client?: string) {
  return client && Object.hasOwn(icons, client) ? icons[client] : undefined
}

export function agentClientLabel(client?: string) {
  if (client === 'chatgpt') return 'ChatGPT'
  if (!client || client === 'unknown' || !agentClientPattern.test(client)) return 'Other'
  return client
    .split('-')
    .map(word => word[0].toUpperCase() + word.slice(1))
    .join(' ')
}
