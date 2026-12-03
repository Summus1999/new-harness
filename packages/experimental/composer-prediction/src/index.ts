/** One cancellable, tool-free prediction per newly completed human turn. */
import { setTimeout as delay } from 'node:timers/promises'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-agent'
import { BlockAssembler, type RequestUserInput } from '@deepseek-ai/dsh-llm'
import { appendPluginRecord, type Session, type SessionId, type SessionSeq } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { deadline, MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { instruction, predictionInput, prepareInput, suggestion, type WindowState } from './context.ts'
import type { ComposerPredictionResult } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Next-message predictions for a live composer. */
    composerPrediction: ComposerPrediction
  }
}

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap { 'composer-prediction': true }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** Exact auxiliary input committed before dispatch, excluded from chat history. */
    'plugin:composer-prediction/request': {
      endSeq: SessionSeq
      sourceSeqs: SessionSeq[]
      version: number
      system: string
      messages: RequestUserInput[]
      provider: string
      model: string
      reasoningEffort?: string
      maxTokens: number
      purpose: 'composer-prediction'
    }
  }
}

/** Host limits for independent, potentially billable calls. */
export interface Config {
  /** Maximum number of whole exchanges to retain. */
  maxExchanges: number
  /** UTF-8 budget for instruction plus serialized transcript. */
  maxInputBytes: number
  /** Provider output budget including any reasoning tokens. */
  maxOutputTokens: number
  /** Maximum literal suggestion length in code points. */
  maxChars: number
  /** Delay before preparing the request, in milliseconds. */
  idleDelayMs: number
  /** Lifetime from turn end through generation, in milliseconds. */
  timeoutMs: number
  /** Host-wide simultaneous prediction limit. */
  maxConcurrent: number
  /** Maximum dispatched calls per rolling hour on this Host. */
  maxCallsPerHour: number
}

interface Opportunity {
  seq: SessionSeq
  started: number
  controller: AbortController
  claimed: boolean
}

const positive = () => z.number().min(1).step(1)

/** Session-bound Remote and owner of all in-flight prediction work. */
export default class ComposerPrediction extends TypertRemoteService {
  static inject = ['typert', 'agents', 'sessions', 'sessionProjections', 'llm']
  static Config: z<Partial<Config>, Config> = z.object({
    maxExchanges: positive().default(2),
    maxInputBytes: positive().default(8192),
    maxOutputTokens: positive().default(96),
    maxChars: positive().default(80),
    idleDelayMs: z.number().min(0).step(1).max(MAX_TIMER_DELAY_MS).default(250),
    timeoutMs: positive().max(MAX_TIMER_DELAY_MS).default(3000),
    maxConcurrent: positive().default(1),
    maxCallsPerHour: positive().default(30),
  })

  private input!: ProjectionHandle<WindowState>
  private readonly live = new Map<Session, Opportunity>()
  private readonly tasks = new Set<Promise<ComposerPredictionResult>>()
  private readonly dispatches: number[] = []

  constructor(ctx: Context, private readonly limits: Config) {
    super(ctx, 'composerPrediction', { namespace: 'composerPrediction' })
    if (limits.idleDelayMs >= limits.timeoutMs) throw new Error('composer-prediction: idleDelayMs must be below timeoutMs')
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    this.input = await ctx.sessionProjections.register(predictionInput(this.limits))
    const invalidate = (session: Session): void => {
      this.live.get(session)?.controller.abort()
      this.live.delete(session)
    }
    ctx.on('session/disposed', invalidate)
    ctx.on('session/event', (session, event) => {
      if (event.type === 'turn/start' || event.type === 'agent/inbox/spliced' || typeof event.surfaceOp === 'object') {
        invalidate(session)
      }
      if (event.type !== 'turn/end' || event.data.reason.kind !== 'completed' || session.header.origin === 'subagent') return
      this.live.set(session, { seq: event.seq, started: performance.now(), controller: new AbortController(), claimed: false })
    })
    ctx.effect(() => async () => {
      for (const session of this.live.keys()) invalidate(session)
      await Promise.allSettled(this.tasks)
    }, 'composer-prediction: cancel pending calls')
  }

  private idle(session: Session): boolean {
    const agent = this.ctx.agents.get(session.id)
    return agent?.session === session && agent.status === 'idle'
      && !agent.inbox.nextStep.length && !agent.inbox.nextTurn.length
  }

  /**
   * Atomically claim one live completion. No history lookup or Session activation.
   * @param sessionId - currently displayed Session.
   * @param endSeq - sequence of its latest completed turn end.
   * @param signal - withdrawal of the requesting editor.
   * @returns one editable line or a normal abstention.
   */
  @Remote({ resources: { session: sessionId => sessionId } })
  async predict(sessionId: SessionId, endSeq: SessionSeq, signal: AbortSignal): Promise<ComposerPredictionResult> {
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') {
      throw new RemoteError('composerPrediction/denied', 'Only the session owner can request suggestions', {})
    }
    const session = this.ctx.sessions.get(sessionId)
    const opportunity = session && this.live.get(session)
    const none = { kind: 'none', endSeq } as const
    if (!session || !opportunity || opportunity.seq !== endSeq || opportunity.claimed || signal.aborted) return none
    opportunity.claimed = true
    const elapsed = performance.now() - opportunity.started
    if (elapsed >= this.limits.timeoutMs || this.tasks.size >= this.limits.maxConcurrent || !this.idle(session)) return none
    using timer = deadline(AbortSignal.any([signal, opportunity.controller.signal]),
      Math.ceil(this.limits.timeoutMs - elapsed), 'PREDICTION_TIMEOUT')
    const task = this.generate(session, endSeq, timer.signal, Math.max(0, this.limits.idleDelayMs - elapsed))
    this.tasks.add(task)
    try {
      return await task
    } catch (_error) {
      if (timer.signal.aborted) return none
      this.ctx.logger.warn('Composer prediction failed. Check the current model configuration and quota.')
      throw new RemoteError('composerPrediction/failed', 'Could not generate a suggestion', {})
    } finally {
      this.tasks.delete(task)
    }
  }

  private async generate(session: Session, endSeq: SessionSeq, signal: AbortSignal, wait: number): Promise<ComposerPredictionResult> {
    const none = { kind: 'none', endSeq } as const
    await delay(wait, undefined, { signal })
    if (!this.idle(session)) return none
    const route = session.requestHeader()?.config
    const source = prepareInput(this.input.stateOf(session), endSeq)
    if (!route || !source) return none
    const { provider, model } = route
    const maxTokens = this.limits.maxOutputTokens
    const call = await this.ctx.llm.prepareCall({ provider, model, maxTokens }, signal, (controls, info) => {
      const effort = info.reasoning?.efforts[0]?.id
      return effort === undefined ? controls : { ...controls, reasoningEffort: effort }
    })
    signal.throwIfAborted()
    if (!this.idle(session)) return none
    const now = performance.now()
    while (this.dispatches[0] !== undefined && this.dispatches[0] <= now - 3_600_000) this.dispatches.shift()
    if (this.dispatches.length >= this.limits.maxCallsPerHour) return none
    const messages: RequestUserInput[] = [{ role: 'user', content: [{ type: 'text', text: source.input }] }]
    const purpose = 'composer-prediction'
    appendPluginRecord(session, 'plugin:composer-prediction/request', {
      endSeq, sourceSeqs: source.sourceSeqs, version: 1, provider, model, maxTokens, system: instruction, messages, purpose,
      ...call.config.reasoningEffort === undefined ? {} : { reasoningEffort: call.config.reasoningEffort },
    })
    signal.throwIfAborted()
    this.dispatches.push(now)
    const assembler = new BlockAssembler()
    let finished = false
    for await (const chunk of call.stream({ ...call.config, messages, system: instruction, sessionId: session.id, purpose, signal })) {
      signal.throwIfAborted()
      if (finished) throw new Error('Unexpected output after prediction finish')
      finished = chunk.type === 'finish'
      assembler.push(chunk)
    }
    signal.throwIfAborted()
    if (!finished || assembler.finish.kind === 'error' || assembler.finish.kind === 'aborted') {
      throw new Error('Prediction provider did not complete')
    }
    if (assembler.finish.kind !== 'stop' || !this.idle(session)) return none
    const text = suggestion(assembler.blocks(), source.latest, this.limits.maxChars)
    return text ? { kind: 'suggestion', endSeq, text } : none
  }
}
