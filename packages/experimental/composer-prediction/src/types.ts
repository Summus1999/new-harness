/** Wire reply scoped to the completed turn the editor observed. */
import type { SessionSeq } from '@deepseek-ai/dsh-session/types'

/** No suggestion is a normal outcome, including stale requests and budget refusals. */
export type ComposerPredictionResult =
  | { kind: 'none'; endSeq: SessionSeq }
  | { kind: 'suggestion'; endSeq: SessionSeq; text: string }

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The caller cannot initiate auxiliary model work. */
    'composerPrediction/denied': Record<string, never>
    /** Prediction failed without changing the main conversation. */
    'composerPrediction/failed': Record<string, never>
  }
}
