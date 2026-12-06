// Saved API requests + recent history, one JSON file per project.
import { app } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ApiRequest } from '@shared/types'

export interface ApiState { requests: ApiRequest[]; history: (ApiRequest & { at: number; status: number })[] }
const file = (projectId: string) => path.join(app.getPath('userData'), 'data', 'api', `${projectId.replace(/[^\w-]/g, '')}.json`)

export async function loadApi(projectId: string): Promise<ApiState> {
  try { return { requests: [], history: [], ...JSON.parse(await fs.readFile(file(projectId), 'utf8')) } } catch { return { requests: [], history: [] } }
}
export async function saveApi(projectId: string, state: ApiState): Promise<void> {
  await fs.mkdir(path.dirname(file(projectId)), { recursive: true })
  await fs.writeFile(file(projectId), JSON.stringify({ requests: state.requests, history: state.history.slice(0, 50) }, null, 2))
}
