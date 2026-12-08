import { computeIsochrone } from './isochrone'
import { DEFAULT_BANDS_MIN, polygonizeIsochrone } from './polygonize'
import type { WorkerRequest, WorkerResponse } from './protocol'

/**
 * Worker entry point. Overpass I/O, graph building, the Dijkstra search and the
 * marching-squares polygonisation all happen here, so the React UI stays
 * responsive even on 100k-node extracts.
 */

const scope = self as unknown as Worker

const post = (message: WorkerResponse) => scope.postMessage(message)

scope.addEventListener('message', (event: MessageEvent<WorkerRequest>) => {
  const message = event.data
  if (!message || message.type !== 'isochrone') return

  const { id, request } = message
  const bands = message.bands?.length ? message.bands : DEFAULT_BANDS_MIN

  computeIsochrone(request, {
    onProgress: (stage, text) => post({ type: 'progress', id, stage, message: text }),
  })
    .then((result) => {
      const startedAt = performance.now()
      const contours = polygonizeIsochrone({
        result,
        mode: request.mode,
        bands,
        origin: result.snapped,
      })
      const polygonizeMs = Math.round(performance.now() - startedAt)

      post({ type: 'result', id, result, bands: contours, polygonizeMs })
    })
    .catch((error: unknown) => {
      post({
        type: 'error',
        id,
        message: error instanceof Error ? error.message : String(error),
      })
    })
})
