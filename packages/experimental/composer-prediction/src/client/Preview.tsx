/** The suggestion is independent of Lexical until an explicit, revision-guarded insertion. */
import { useLayoutEffect, useRef, useState } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionSeq } from '@deepseek-ai/dsh-session/types'
import css from './Preview.module.css'

/** Session-bound observations and operations injected by the plugin. */
export interface PreviewInjected {
  hooks: { predictionSource: HostObservable<SessionSeq | null> }
  live(seq: SessionSeq): boolean
  predict(seq: SessionSeq, signal: AbortSignal): Promise<string | null>
  reportFailure(): void
}

type Runtime = PropsRuntime<'conversation.input.suggestion'>
type Props = Pick<Runtime, 'running' | 'mobile' | 'draftRev' | 'available' | 'bind' | 'useAccess'>
  & Pick<PropsLocale<'composerPrediction'>, 't'> & InjectFace<PreviewInjected>
  & { inputActions: Pick<Runtime['inputActions'], 'captureInsertion' | 'insertText'> }

/**
 * Preview one live completion until the user edits, accepts or dismisses it.
 * @param props - binding-scoped input actions and the editor's keyboard registration.
 * @returns the literal suggestion or no UI while waiting.
 */
export function Preview({ running, mobile, draftRev, available, bind, inputActions, usePredictionSource,
  live, predict, reportFailure, useAccess, t }: Props) {
  const allowed = useAccess('composerPrediction/predict')
  const seq = usePredictionSource(value => value)
  const [candidate, setCandidate] = useState<{ seq: SessionSeq; text: string; accept: () => boolean }>()
  const last = useRef<SessionSeq | null>(null)
  useLayoutEffect(() => {
    if (seq === null || running || seq === last.current) return
    last.current = seq
    if (!allowed || !available() || document.hidden) return
    const span = inputActions.captureInsertion()
    if (span.draftRev !== draftRev || span.start !== 0 || span.end !== 0) return
    const controller = new AbortController()
    const { signal } = controller
    const valid = (): boolean => !signal.aborted && live(seq) && !document.hidden && available()
      && inputActions.captureInsertion().draftRev === span.draftRev
    const dismiss = (): void => { controller.abort(); setCandidate(undefined) }
    let accept: (() => boolean) | undefined
    const unbind = bind((action) => {
      if (signal.aborted) return false
      if (action === 'accept') return accept?.() ?? false
      dismiss()
      return true
    })
    document.addEventListener('visibilitychange', dismiss)
    void predict(seq, signal).then((text) => {
      if (signal.aborted) return
      if (!text || !valid()) { dismiss(); return }
      accept = () => {
        const applied = valid() && inputActions.insertText(text, span)
        dismiss()
        return applied
      }
      setCandidate({ seq, text, accept })
    }, () => {
      if (!signal.aborted) { reportFailure(); dismiss() }
    })
    return () => {
      unbind()
      controller.abort()
      document.removeEventListener('visibilitychange', dismiss)
      setCandidate(undefined)
    }
  }, [seq, running, draftRev, allowed, available, bind, inputActions, live, predict, reportFailure])
  if (!allowed || !candidate || candidate.seq !== seq || running) return null
  return (
    <button type="button" data-composer-suggestion className={css.suggestion}
      aria-label={t('accept') + ' · ' + candidate.text}
      onMouseDown={(event) => { event.preventDefault() }} onClick={candidate.accept}>
      <span>{candidate.text}</span>
      {!mobile && <kbd>{t('tab')}</kbd>}
    </button>
  )
}
