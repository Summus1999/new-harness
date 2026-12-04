/** Provider balance reads and post-turn checks scoped to one account launcher and connection. */
import type { Context } from '@deepseek-ai/cordis'
import type { LlmBalanceResult, LlmProviderInfo, SessionId } from '@deepseek-ai/dsh-api-remotes/client'
import type { AccountClientMetadata, AccountWallet } from '@deepseek-ai/dsh-deepseek-account/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { readAlerts, writeAlerts, type BalanceAlerts } from './balance-alerts.ts'

const providers = new Map([
  ['deepseek-account', 'DeepSeek'], ['deepseek-official', 'DeepSeek API'],
  ['moonshotai', 'Kimi'], ['moonshotai-cn', 'Kimi CN'], ['minimax', 'MiniMax'], ['minimax-cn', 'MiniMax CN'],
  ['zai', 'GLM'], ['zai-coding-cn', 'GLM CN'], ['zhipu', 'GLM CN'], ['glm', 'GLM'],
  ['google', 'Gemini'], ['openai', 'GPT'], ['anthropic', 'Claude'],
])
const billingOnly = new Set(['google', 'openai', 'anthropic'])

type Reading = LlmBalanceResult | { status: 'account'; paid: readonly AccountWallet[]; granted: readonly AccountWallet[] }

/** Each successful reading retains its own timestamp across failed refreshes. */
export interface BalanceRow extends LlmProviderInfo {
  current: boolean
  loading: boolean
  result?: Reading
  updated?: number
  error?: 'failed' | 'timeout' | 'auth'
}

/** A directory failure does not discard the last readable rows. */
export interface BalanceState {
  phase: 'closed' | 'loading' | 'failed' | 'ready'
  rows: BalanceRow[]
  alerts?: BalanceAlerts
}

/** The launcher owns visibility and the controller owns refresh lifetimes. */
export interface BalanceInjected {
  hooks: { balances: HostObservable<BalanceState> }
  saveAlerts(alerts: BalanceAlerts): boolean
  openBalances(): void
  closeBalances(): void
  refreshBalances(provider?: string): void
}

/** Read the composer's selection when the user opens or refreshes the panel. */
function currentProvider(ctx: Context, sessionId?: SessionId): string | undefined {
  const sessions = ctx.get('sessions')
  const visible = sessions && Object.values(sessions.list.getSnapshot().byId).find(row => (row.retainedBy.mainView ?? 0) > 0)
  if (sessionId !== undefined && visible?.id !== sessionId) return
  if (visible && sessions.binding(visible.id)) return ctx.get('modelDirectories')?.directoryFor(visible.id).store.getSnapshot().current?.provider
}

/**
 * Keep readings between openings until their credentials or configuration change.
 * @param ctx - client owning the account launcher and Remote operations.
 * @param account - current metadata, absent without a signed-in account.
 * @returns the panel observable, its actions and credential invalidation operation.
 */
export function createBalances(ctx: Context, account: () => AccountClientMetadata | undefined):
  Omit<BalanceInjected, 'hooks'> & {
    state: HostObservable<BalanceState>
    invalidate: () => void
    afterTurn: (id: SessionId) => Promise<void>
  } {
  let alerts = readAlerts()
  const state = createSnapshotStore<BalanceState>({ phase: 'closed', rows: [], alerts })
  let active: AbortController | undefined
  const read = async (id: string, signal: AbortSignal): Promise<Reading> => {
    try {
      if (id === 'deepseek-account') {
        const client = account()
        if (!client) return { status: 'missing' }
        const reply = await ctx.remote.account.getBalance(client)
        if (reply.ok && reply.value?.status === 'ready' && (reply.value.value.length || reply.value.bonusWallets.length)) {
          return { status: 'account', paid: reply.value.value, granted: reply.value.bonusWallets }
        }
      } else {
        const reply = await ctx.remote.llmBalance.get(id, signal)
        if (reply.ok) return reply.value
      }
    } catch {
      // Transport failures belong to this row. No raw Remote error reaches the view.
      return { status: 'failed' }
    }
    return { status: 'failed' }
  }

  const load = async (force: boolean, only?: string, background = false) => {
    active?.abort()
    const request = active = new AbortController()
    const old = state.getSnapshot().rows
    if (!background) state.set({ phase: 'loading', rows: old, alerts })
    try {
      const directory = await ctx.remote.llmBalance.list()
      if (request.signal.aborted) return
      if (!directory.ok) {
        if (!background) state.set({ phase: 'failed', rows: old, alerts })
        return
      }
      const { providers: routes, maxAgeMs, concurrency } = directory.value
      const current = currentProvider(ctx)
      const previous = new Map(old.map(row => [row.id, row]))
      const now = Date.now()
      const rows = routes.flatMap((p) => {
        const display = providers.get(p.id)
        if (!display || (p.id === 'deepseek-account' && !account())) return []
        const cached = previous.get(p.id)
        if (background && p.id !== only && !cached) return []
        const expired = cached?.updated === undefined || cached.error !== undefined || now - cached.updated >= maxAgeMs
        const loading = background ? only === p.id && expired
          : only === undefined ? force || expired : only === p.id || cached === undefined
        const name = p.name === p.id ? display : p.name
        return { ...cached, ...p, name, current: p.id === current, loading }
      }).sort((a, b) => Number(b.current) - Number(a.current))
      if (!background) state.set({ phase: 'ready', rows, alerts })
      const queue = rows.filter(row => row.loading).values()
      const worker = async () => {
        for (const row of queue) {
          const result = await read(row.id, request.signal)
          if (request.signal.aborted) return
          const settled: BalanceRow = { id: row.id, name: row.name, current: row.current, loading: false }
          if (result.status === 'failed' || result.status === 'timeout' || result.status === 'auth') {
            settled.error = result.status
            if (result.status !== 'auth' && row.result && row.result.status !== 'missing' && row.updated !== undefined) {
              settled.result = row.result
              settled.updated = row.updated
            }
          } else {
            settled.result = result
            settled.updated = Date.now()
          }
          const next = (background ? rows : state.getSnapshot().rows).map(item => item.id === row.id ? settled : item)
          state.set({ phase: background ? 'closed' : 'ready', rows: next, alerts })
        }
      }
      await Promise.all(Array.from({ length: Math.min(rows.length, concurrency) }, worker))
    } catch {
      if (!background && !request.signal.aborted) state.set({ phase: 'failed', rows: old, alerts })
    } finally {
      if (background && active === request) active = undefined
    }
  }
  const closeBalances = () => {
    active?.abort()
    active = undefined
    const rows = state.getSnapshot().rows.filter(row => row.result).map(row => ({ ...row, loading: false }))
    state.set({ phase: 'closed', rows, alerts })
  }
  const invalidate = () => {
    const open = state.getSnapshot().phase !== 'closed'
    closeBalances()
    state.set({ phase: 'closed', rows: [], alerts })
    if (open) void load(false)
  }
  return {
    state, invalidate, closeBalances,
    saveAlerts: (next) => {
      if (!writeAlerts(next)) return false
      alerts = next
      state.set({ ...state.getSnapshot(), alerts })
      return true
    },
    afterTurn: async (sessionId) => {
      if (active || !alerts.enabled) return
      const id = currentProvider(ctx, sessionId)
      if (id && providers.has(id) && !billingOnly.has(id)) await load(false, id, true)
    },
    openBalances: () => { void load(false) },
    refreshBalances: (provider?: string) => { void load(true, provider) },
  }
}
