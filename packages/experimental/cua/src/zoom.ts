/** Render a window detail from an authorized capture without requesting a second native observation. */
import { Buffer } from 'node:buffer'
import type { Context } from '@deepseek-ai/cordis'
import type { CuaCoordinates } from './coordinates.ts'
import { NativeError } from './native-client.ts'
import type { CuaBounds, CuaZoom } from './types.ts'

/**
 * Bound the output before allocating pixels. Normal attachment admission and route limits still apply.
 * @param attachments - Store that owns the full screenshot.
 * @param crop - Host-resolved source and extraction bounds.
 * @param windowId - Window associated with the captured pixels.
 * @param zoom - Requested full-image rectangle and magnification.
 * @param signal - Cancellation of the authorized screenshot request.
 * @returns Encoded crop and its exact native bounds for screenshot admission.
 */
export async function magnify(
  attachments: Pick<Context['attachments'], 'imageLimits' | 'readImage'>,
  crop: ReturnType<CuaCoordinates['crop']>, windowId: string, zoom: CuaZoom, signal: AbortSignal,
): Promise<{ data: string; mimeType: 'image/png'; pixelWidth: number; pixelHeight: number; bounds: CuaBounds; windowId: string }> {
  const width = Math.round(zoom.width * zoom.scale)
  const height = Math.round(zoom.height * zoom.scale)
  const { maxImagePixels, maxImageDimension } = attachments.imageLimits
  if (width > maxImageDimension || height > maxImageDimension || width * height > maxImagePixels) {
    throw new NativeError('INVALID_ARGUMENT', 'Zoom exceeds image limits. Reduce the rectangle or scale')
  }
  signal.throwIfAborted()
  try {
    const { data } = await attachments.readImage(crop.original, signal)
    signal.throwIfAborted()
    const { default: sharp } = await import('sharp')
    const bytes = await sharp(Buffer.from(data), { limitInputPixels: maxImagePixels })
      .extract(crop.region).resize(width, height, { fit: 'fill' }).png().toBuffer()
    signal.throwIfAborted()
    return { data: bytes.toString('base64'), mimeType: 'image/png', pixelWidth: width, pixelHeight: height,
      bounds: crop.bounds, windowId }
  } catch (cause) {
    signal.throwIfAborted()
    throw new NativeError('SCREENSHOT_IMAGE_FAILED', 'Cannot render this zoom. Take a fresh screenshot', { cause })
  }
}
