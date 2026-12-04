/** Agent-owned mapping from observed screenshot pixels or integer ratios to native window coordinates. */
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'
import type { CuaAppHandle, CuaOperation, CuaWindowInfo, CuaZoom, CuaBounds } from './types.ts'
import { NativeError } from './native-client.ts'

interface Capture {
  original: ImageAttachmentRef
  deliveredId: ImageAttachmentRef['attachmentId']
  bounds: CuaBounds
  details?: Map<string, { bounds: CuaBounds; width: number; height: number }>
}

// Store only the delivered geometry for each distinct crop of the current capture.
function zoomKey({ source, x, y, width, height, scale }: CuaZoom): string {
  return JSON.stringify([source, x, y, width, height, scale])
}

interface Crop {
  original: ImageAttachmentRef
  region: { left: number; top: number; width: number; height: number }
  bounds: CuaBounds
  commit(image: { width: number; height: number }): void
}

interface Frame {
  capture?: Capture
  width: number
  height: number
  image?: { width: number; height: number }
}

/** Tracks only the current window geometry and last successfully prepared screenshot. */
export class CuaCoordinates {
  private readonly applications = new Map<CuaAppHandle, Map<string, Frame>>()

  /**
   * Invalidate screenshot mappings when a window closes or changes size.
   * @param appHandle - native application selection.
   * @param windows - freshly observed windows.
   * @param windowId - selected window for a scoped observation; omission means a complete application inventory.
   */
  observe(appHandle: CuaAppHandle, windows: readonly CuaWindowInfo[], windowId?: string): void {
    const previous = this.applications.get(appHandle)
    const current = new Map<string, Frame>(windowId === undefined ? [] : previous)
    if (windowId !== undefined && !windows.some(window => window.windowId === windowId)) current.delete(windowId)
    for (const window of windows) {
      const { width, height } = window.bounds
      const old = previous?.get(window.windowId)
      current.set(window.windowId, old?.width === width && old.height === height ? old : { width, height })
    }
    this.applications.set(appHandle, current)
  }

  /**
   * Bind the exact image delivered to the model to its native window size.
   * @param appHandle - native application selection.
   * @param windowId - selected native window.
   * @param bounds - capture-time window size in the provider’s native units.
   * @param image - encoded model-request image dimensions.
   * @param capture - Stored full image for subsequent zoom requests, when available.
   */
  screenshot(
    appHandle: CuaAppHandle, windowId: string, bounds: { width: number; height: number }, image: { width: number; height: number },
    capture?: Capture,
  ): void {
    let frames = this.applications.get(appHandle)
    if (!frames) { frames = new Map(); this.applications.set(appHandle, frames) }
    frames.set(windowId, {
      width: bounds.width, height: bounds.height, image: { width: image.width, height: image.height }, ...capture && { capture },
    })
  }

  /**
   * Resolve a crop against the stored original. Round outwards so both edges include every requested pixel.
   * @param app - Authorized application.
   * @param windowId - Selected window.
   * @param zoom - Rectangle in delivered full screenshot pixels.
   * @returns Source, exact extraction rectangle and a commit guarded against replacement during encoding.
   */
  crop(app: CuaAppHandle, windowId: string, zoom: CuaZoom): Crop {
    const frame = this.applications.get(app)?.get(windowId)
    const capture = frame?.capture
    if (!frame?.image || !capture || capture.deliveredId !== zoom.source) {
      throw new NativeError('STALE_SNAPSHOT', 'Take a fresh full screenshot of this window before zooming')
    }
    const { original, bounds } = capture
    const { x, y, width, height } = zoom
    if (x + width > frame.image.width || y + height > frame.image.height) {
      throw new NativeError('INVALID_ARGUMENT', 'Zoom rectangle extends outside the full screenshot')
    }
    const left = Math.floor(x * original.width / frame.image.width)
    const top = Math.floor(y * original.height / frame.image.height)
    const region = { left, top,
      width: Math.ceil((x + width) * original.width / frame.image.width) - left,
      height: Math.ceil((y + height) * original.height / frame.image.height) - top }
    const area = {
      x: bounds.x + left * bounds.width / original.width, y: bounds.y + top * bounds.height / original.height,
      width: region.width * bounds.width / original.width, height: region.height * bounds.height / original.height,
    }
    return { original, region, bounds: area, commit: (image) => {
      if (this.applications.get(app)?.get(windowId)?.capture !== capture) {
        throw new NativeError('STALE_SNAPSHOT', 'The screenshot changed during zoom. Capture it again')
      }
      capture.details ??= new Map()
      capture.details.set(zoomKey(zoom), { bounds: area, width: image.width, height: image.height })
    } }
  }

  /** Invalidate pre-input crops without changing ordinary full-window coordinate behavior.
   * @param app - Application whose input may affect any of its windows.
   */
  invalidateCrops(app: CuaAppHandle): void {
    for (const frame of this.applications.get(app)?.values() ?? []) delete frame.capture
  }

  /**
   * Convert admitted coordinate arguments once, before native dispatch.
   * @param request - model request already checked by the operation schema.
   * @returns native parameters with Host-only coordinate options removed.
   */
  parameters(request: CuaOperation): Record<string, JsonValue> {
    const params = request.params
    const native = z.record(z.string(), z.json()).parse(params)
    if (!('x' in params) && !('fromX' in params)) return native
    const frame = this.applications.get(params.appHandle as CuaAppHandle)?.get(params.windowId)
    if (!frame || frame.width <= 0 || frame.height <= 0) throw new NativeError('STALE_SNAPSHOT', 'Read fresh window state before coordinate input')
    const relative = params.relative === true
    if (!relative && !frame.image) throw new NativeError('SCREENSHOT_REQUIRED', 'Take a fresh screenshot before using absolute pixel coordinates')
    const zoom = 'zoom' in params ? params.zoom : undefined
    const detail = zoom && frame.capture?.details?.get(zoomKey(zoom))
    if (zoom && !detail) {
      throw new NativeError('STALE_SNAPSHOT', 'Inspect a fresh zoom of this window before clicking')
    }
    delete native.zoom
    const convert = (value: number, axis: 'width' | 'height'): number => {
      const pixels = detail?.[axis] ?? frame.image?.[axis] ?? frame[axis]
      if (relative) return Math.min(value / 1000 * frame[axis], Math.max(0, frame[axis] - 1))
      if (value >= pixels) throw new NativeError('INVALID_ARGUMENT', detail
        ? `Use crop-local pixels from (0,0) inside ${detail.width}×${detail.height}. Omit image for full screenshot pixels.`
        : 'Coordinate is outside the latest screenshot')
      if (detail && frame.capture) {
        const origin = axis === 'width' ? 'x' : 'y'
        return detail.bounds[origin] - frame.capture.bounds[origin] + value * detail.bounds[axis] / pixels
      }
      return value * frame[axis] / pixels
    }
    delete native.relative
    if ('x' in params) { native.x = convert(params.x, 'width'); native.y = convert(params.y, 'height') }
    else {
      native.fromX = convert(params.fromX, 'width'); native.fromY = convert(params.fromY, 'height')
      native.toX = convert(params.toX, 'width'); native.toY = convert(params.toY, 'height')
    }
    return native
  }
}
