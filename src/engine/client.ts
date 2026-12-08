import type { IsochroneRequest, IsochroneResponse, ProgressStage } from './isochrone'
import type { IsochroneFeatureCollection } from './polygonize'
import type { WorkerRequest, WorkerResponse } from './protocol'

export interface RunHandlers {
  onProgress?: (stage: ProgressStage, message: string) => void
}

export interface IsochroneClientOptions {
  onError?: (error: Error) => void
}

export interface IsochroneRunResult {
  result: IsochroneResponse
  bands: IsochroneFeatureCollection
  polygonizeMs: number
}

export interface IsochroneHandle {
  result: Promise<IsochroneRunResult>
  cancel: () => void
}

/**
 * Spawns the routing worker lazily and exposes one promise per request.
 * Cancelling terminates the worker, which is the only way to abort a fetch
 * that is already in flight inside it.
 */
export function createIsochroneClient(options: IsochroneClientOptions = {}) {
  let worker: Worker | null = null
  let nextId = 1
  let pending:
    | {
        id: number
        handlers: RunHandlers
        resolve: (value: IsochroneRunResult) => void
        reject: (error: Error) => void
      }
    | null = null

  const ensureWorker = (): Worker => {
    if (worker) return worker

    const instance = new Worker(new URL('./worker.ts', import.meta.url), {
      type: 'module',
    })

    instance.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
      const message = event.data
      if (!pending || message.id !== pending.id) return

      if (message.type === 'progress') {
        pending.handlers.onProgress?.(message.stage, message.message)
        return
      }

      const current = pending
      pending = null

      if (message.type === 'result') {
        current.resolve({
          result: message.result,
          bands: message.bands,
          polygonizeMs: message.polygonizeMs,
        })
      } else {
        current.reject(new Error(message.message))
      }
    })

    instance.addEventListener('error', (event) => {
      const error = new Error(event.message || 'Routing worker crashed')
      options.onError?.(error)
      const current = pending
      pending = null
      current?.reject(error)
    })

    worker = instance
    return instance
  }

  const dispose = (): void => {
    worker?.terminate()
    worker = null
    pending?.reject(new Error('Request cancelled'))
    pending = null
  }

  return {
    run(
      request: IsochroneRequest,
      bands: readonly number[],
      handlers: RunHandlers = {},
    ): IsochroneHandle {
      const instance = ensureWorker()
      const id = nextId++

      // Only one search at a time; supersede whatever was outstanding.
      pending?.reject(new Error('Superseded by a newer request'))
      const promise = new Promise<IsochroneRunResult>((resolve, reject) => {
        pending = { id, handlers, resolve, reject }
      })

      const message: WorkerRequest = {
        type: 'isochrone',
        id,
        request,
        // The worker falls back to its default bands when this is empty.
        bands: Array.isArray(bands) ? [...bands] : [],
      }
      instance.postMessage(message)

      return { result: promise, cancel: dispose }
    },

    dispose,
  }
}
