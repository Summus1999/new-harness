/** Owner-only balance reads follow the lifetime of their registered inference route. */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import z from '@deepseek-ai/schemastery'
import { HarnessError } from './error.ts'
import { attributionHeaders } from './attribution.ts'
import type { LlmAdapter } from './index.ts'
import type { LlmBalanceResult, LlmProviderInfo } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Account and key credit queries for registered model routes. */
    llmBalance: LlmBalance
  }
}

/** Refresh policy for provider credits. */
export interface BalanceConfig {
  /** Deadline for an adapter balance request in milliseconds. */
  balanceTimeoutMs: number
  /** Maximum age of a cached reading on reopening, in milliseconds. Zero always refreshes. */
  balanceMaxAgeMs: number
  /** Maximum number of parallel reads per balance panel. */
  balanceConcurrency: number
}

/** Public timing and concurrency settings for on-demand reads. */
export const balanceConfig = z.object({
  balanceTimeoutMs: z.number().min(1).step(1).max(MAX_TIMER_DELAY_MS).default(8000),
  balanceMaxAgeMs: z.number().min(0).step(1).max(Number.MAX_SAFE_INTEGER).default(60000),
  balanceConcurrency: z.number().min(1).step(1).max(Number.MAX_SAFE_INTEGER).default(4),
})

interface BalanceOptions {
  list(): LlmProviderInfo[]
  lookup(provider: string): { readonly adapter: LlmAdapter } | undefined
  policy: BalanceConfig
}

/** Remote queries accept only a registered provider ID. The route owns both destination and authorization. */
export class LlmBalance extends TypertRemoteService {
  private readonly lifetime = new AbortController()

  constructor(ctx: Context, private readonly options: BalanceOptions) {
    super(ctx, 'llmBalance')
    ctx.effect(() => () => { this.lifetime.abort() }, 'llmBalance: cancel provider requests')
  }

  /**
   * List registered routes without loading keys or contacting providers.
   * @returns live routes and the UI's on-demand refresh policy.
   */
  @Remote
  list(): { providers: LlmProviderInfo[]; maxAgeMs: number; concurrency: number } {
    const { balanceConcurrency, balanceMaxAgeMs } = this.options.policy
    return { providers: this.options.list(), maxAgeMs: balanceMaxAgeMs, concurrency: balanceConcurrency }
  }

  /**
   * Query one provider and discard responses from a replaced route.
   * @param provider - active inference route.
   * @param signal - cancelled when the requesting surface leaves.
   * @returns sanitized credit amounts or a reportable status, without provider response text.
   */
  @Remote
  async get(provider: string, signal: AbortSignal): Promise<LlmBalanceResult> {
    const route = this.options.lookup(provider)
    if (!route?.adapter.balance) return { status: 'unsupported' }
    const timeout = AbortSignal.timeout(this.options.policy.balanceTimeoutMs)
    const combined = AbortSignal.any([signal, timeout, this.lifetime.signal])
    try {
      combined.throwIfAborted()
      const value = await route.adapter.balance(provider, combined)
      combined.throwIfAborted()
      if (route === this.options.lookup(provider)) return value
    } catch (error) {
      // A provider or credential exception can contain private request details.
      if (timeout.aborted) return { status: 'timeout' }
      if (error instanceof HarnessError) {
        if (error.code === 'MISSING_CREDENTIAL') return { status: 'missing' }
        if (error.code === 'INVALID_CREDENTIAL') return { status: 'auth' }
      }
    }
    return { status: 'failed' }
  }
}

/**
 * Read a small JSON balance document. The provider decoder projects only recognized amounts.
 * @param url - fixed official balance endpoint.
 * @param headers - authorization for this destination.
 * @param signal - operation lifetime including the response body.
 * @param decode - provider-specific validation and projection.
 * @returns normalized balance or a sanitized HTTP failure.
 */
export async function requestBalance(
  url: string, headers: Readonly<Record<string, string>>, signal: AbortSignal,
  decode: (body: unknown) => LlmBalanceResult,
): Promise<LlmBalanceResult> {
  signal.throwIfAborted()
  const response = await fetch(url, { headers: { ...headers, ...attributionHeaders() }, redirect: 'error', signal })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    return { status: response.status === 401 || response.status === 403 ? 'auth' : 'failed' }
  }
  // Reject oversized documents before buffering provider-controlled text.
  const chunks: Uint8Array[] = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > 65536) return { status: 'failed' }
    chunks.push(chunk)
  }
  return decode(JSON.parse(Buffer.concat(chunks).toString('utf8')))
}
