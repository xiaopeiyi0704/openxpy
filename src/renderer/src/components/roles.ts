import type { RoleId, Verdict } from '@shared/types'
import { getState } from '../store'

export const ROLE_UI: Record<RoleId, { name: string; icon: string; color: string; tagline: string }> = {
  dev: { name: 'xpy', icon: 'sparkle', color: '#4c8dff', tagline: 'Your AI assistant' },
  product: { name: 'Product', icon: 'lightbulb', color: '#b47cff', tagline: 'Real need & UX' },
  qa: { name: 'QA', icon: 'beaker', color: '#3fb950', tagline: 'Bugs & tests' },
  release: { name: 'Release', icon: 'rocket', color: '#f0883e', tagline: 'Build, ship, rollback' },
  boss: { name: 'Boss', icon: 'star-full', color: '#e3b341', tagline: 'Final call' }
}

export const VERDICT_UI: Record<Verdict, { label: string; cls: string }> = {
  pass: { label: 'PASS', cls: 'ok' },
  ship: { label: 'SHIP', cls: 'ok' },
  concerns: { label: 'CONCERNS', cls: 'warn' },
  discuss: { label: 'DISCUSS', cls: 'warn' },
  block: { label: 'BLOCK', cls: 'bad' },
  fix: { label: 'FIX', cls: 'bad' }
}

/** Display info for any role, including plugin roles. */
export function roleUi(id: RoleId): { name: string; icon: string; color: string; tagline: string } {
  const builtin = (ROLE_UI as Record<string, { name: string; icon: string; color: string; tagline: string }>)[id]
  if (builtin) return builtin
  const r = getState().roles.find((x) => x.id === id)
  return { name: r?.name || id, icon: r?.icon || 'person', color: r?.color || '#8b949e', tagline: r?.tagline || (r?.plugin ? `from plugin ${r.plugin}` : '') }
}
/** every role you can @mention (the main assistant, xpy, needs no mention): built-in first, then plugin roles */
export function allRoleIds(): RoleId[] {
  return ['product', 'qa', 'release', 'boss', ...getState().roles.filter((r) => !r.builtin).map((r) => r.id)]
}
/** roles that review every change (product, qa, release + plugin reviewers) */
export function reviewerRoleIds(): RoleId[] {
  const r = getState().roles.filter((x) => x.reviewer).map((x) => x.id)
  return r.length ? r : ['product', 'qa', 'release']
}

/** Remove the machine-readable last line from display. */
export const stripVerdict = (t: string) => t.replace(/\n?\s*(VERDICT|DECISION):\s*[A-Z]+\s*$/i, '').trimEnd()
