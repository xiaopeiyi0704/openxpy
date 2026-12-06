import type { Verdict } from '@shared/types'

export function parseVerdictClient(text: string): Verdict | undefined {
  const m = text.match(/(?:VERDICT|DECISION):\s*(PASS|CONCERNS|BLOCK|SHIP|FIX|DISCUSS)\s*$/im)
  return m ? (m[1].toLowerCase() as Verdict) : undefined
}
