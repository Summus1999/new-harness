/** Activate prediction only while its Host endpoint and a live main composer are present. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { SessionId, SessionSeq } from '@deepseek-ai/dsh-session/types'
import remote from '@deepseek-ai/dsh-composer-prediction/remote'
import { Preview, type PreviewInjected } from './Preview.tsx'

export const inject = ['remote', 'slots', 'locale', 'sessions', 'connection']

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { composerPrediction: 'accept' | 'tab' }
}

function register(ctx: Context): void {
  const resets = new Set<() => void>()
  ctx.on('connection/reset', () => { for (const reset of resets) reset() })
  ctx.effect(() => ctx.locale.register('composerPrediction', {
    en: { tab: 'Tab', accept: 'Insert suggestion' }, zh: { tab: 'Tab', accept: '插入建议' }, ja: { tab: 'Tab', accept: '候補を挿入' },
    de: { tab: 'Tab', accept: 'Vorschlag einfügen' }, fr: { tab: 'Tab', accept: 'Insérer la suggestion' },
    es: { tab: 'Tab', accept: 'Insertar sugerencia' }, pt: { tab: 'Tab', accept: 'Inserir sugestão' }, ru: { tab: 'Tab', accept: 'Вставить подсказку' },
  }))
  ctx.slots.inject('conversation.input.suggestion', () => ctx.slots.register({
    name: 'conversation.input.suggestion', locale: 'composerPrediction',
    inject: (sessionId: SessionId): PreviewInjected => {
      const binding = ctx.sessions.binding(sessionId)
      if (!binding) throw new Error('composer-prediction: missing session binding')
      let current: SessionSeq | null = null
      const live = (seq: SessionSeq): boolean => current === seq && ctx.sessions.binding(sessionId) === binding
      return {
        live,
        hooks: {
          predictionSource: {
            getSnapshot: () => current,
            subscribe(listener) {
              const reset = (): void => { current = null; listener() }
              resets.add(reset)
              const stop = binding.eventSource.subscribe(() => {
                const { change } = binding.eventSource.getSnapshot()
                if (change.kind === 'replace') { reset(); return }
                if (change.kind !== 'append') return
                const previous = current
                for (const { event } of change.entries) {
                  if (event.type === 'turn/end') current = event.data.reason.kind === 'completed' ? event.seq : null
                  else if (event.type === 'turn/start' || event.type === 'agent/inbox/spliced'
                    || ('surfaceOp' in event && typeof event.surfaceOp === 'object')) current = null
                }
                if (current !== previous) listener()
              })
              return () => { current = null; resets.delete(reset); stop() }
            },
          },
        },
        async predict(seq, signal) {
          const result = await ctx.remote.composerPrediction.predict(sessionId, seq, signal)
          if (!result.ok) throw result.error
          const reply = result.value
          return reply.kind === 'suggestion' && reply.endSeq === seq ? reply.text : null
        },
        reportFailure: () => { ctx.logger.warn('Message suggestion unavailable. Check the model configuration and quota.') },
      }
    },
  }, Preview))
}

/**
 * Mount the generated namespace before its consumer and withdraw them in reverse order.
 * @param ctx - optional browser plugin lifetime.
 * @returns joined UI and Remote disposer.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const unmount = await ctx.remote.$mount(remote)
  const ui = ctx.inject(['remote.composerPrediction', 'sessions', 'locale', 'slots', 'connection'], register)
  try { await ui } catch (error) { await ui.dispose(); await unmount(); throw error }
  return async () => { await ui.dispose(); await unmount() }
}
