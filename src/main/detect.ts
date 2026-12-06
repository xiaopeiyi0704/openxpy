// Zero-config project detection: languages and build tools from marker files + a shallow source scan.
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { gitInfo } from './git'

const MARKERS: [string, string[], string[]][] = [
  // file, languages, build tools
  ['pom.xml', ['java'], ['maven']],
  ['build.gradle', ['java'], ['gradle']],
  ['build.gradle.kts', ['kotlin'], ['gradle']],
  ['settings.gradle.kts', ['kotlin'], ['gradle']],
  ['package.json', ['node'], []],
  ['pnpm-lock.yaml', [], ['pnpm']],
  ['yarn.lock', [], ['yarn']],
  ['package-lock.json', [], ['npm']],
  ['bun.lockb', [], ['bun']],
  ['pyproject.toml', ['python'], []],
  ['poetry.lock', [], ['poetry']],
  ['uv.lock', [], ['uv']],
  ['requirements.txt', ['python'], ['pip']],
  ['setup.py', ['python'], ['pip']],
  ['go.mod', ['go'], ['go']],
  ['Cargo.toml', ['rust'], ['cargo']],
  ['Gemfile', ['ruby'], ['bundler']],
  ['composer.json', ['php'], ['composer']],
  ['Dockerfile', [], ['docker']],
  ['docker-compose.yml', [], ['docker']],
  ['compose.yaml', [], ['docker']]
]

const EXT_LANG: Record<string, string> = {
  '.py': 'python', '.java': 'java', '.kt': 'kotlin', '.kts': 'kotlin', '.ts': 'typescript', '.tsx': 'typescript',
  '.js': 'node', '.jsx': 'node', '.mjs': 'node', '.go': 'go', '.rs': 'rust', '.rb': 'ruby', '.php': 'php',
  '.cs': 'csharp', '.scala': 'scala', '.swift': 'swift'
}

export const IGNORED_DIRS = new Set([
  '.git', 'node_modules', '.venv', 'venv', '__pycache__', '.idea', '.vscode', 'target', 'build', 'dist', 'out',
  '.gradle', '.next', '.nuxt', '.cache', 'coverage', '.mypy_cache', '.pytest_cache', '.tox', 'vendor'
])

async function scanExtensions(dir: string, depth: number, found: Set<string>): Promise<void> {
  if (depth < 0) return
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!IGNORED_DIRS.has(e.name) && !e.name.startsWith('.')) await scanExtensions(path.join(dir, e.name), depth - 1, found)
    } else {
      const lang = EXT_LANG[path.extname(e.name).toLowerCase()]
      if (lang) found.add(lang)
    }
  }
}

export async function detectProject(dir: string): Promise<{ languages: string[]; buildTools: string[]; gitRemote?: string }> {
  const langs = new Set<string>()
  const tools = new Set<string>()
  for (const [file, l, t] of MARKERS) {
    if (existsSync(path.join(dir, file))) { l.forEach((x) => langs.add(x)); t.forEach((x) => tools.add(x)) }
  }
  if (existsSync(path.join(dir, 'package.json')) && ![...tools].some((t) => ['pnpm', 'yarn', 'bun'].includes(t))) tools.add('npm')
  await scanExtensions(dir, 4, langs)
  if (langs.has('typescript')) langs.delete('node'), langs.add('typescript')
  const git = await gitInfo(dir)
  return { languages: [...langs].sort(), buildTools: [...tools].sort(), gitRemote: git.remote }
}
