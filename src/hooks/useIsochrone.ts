import { useCallback, useRef, useState } from 'react'
import { createIsochroneClient } from '../engine/client'
import type { IsochroneRequest, IsochroneResponse } from '../engine/isochrone'
import type { IsochroneFeatureCollection } from '../engine/polygonize'

export interface IsochroneState {
  status: 'idle' | 'working' | 'done' | 'error'
  stage: string | null
  result: IsochroneResponse | null
  bands: IsochroneFeatureCollection | null
  polygonizeMs: number | null
  error: string | null
}

/**
 * One worker per page: created lazily and intentionally never disposed by
 * component cleanup. React StrictMode mounts effects twice in development, and
 * terminating the worker mid-request would reject the first search.
 */
let sharedClient: ReturnType<typeof createIsochroneClient> | null = null

/**
 * Bridges React to the routing Web Worker. All heavy work (Overpass fetch,
 * graph build, Dijkstra, polygonisation) happens off the main thread.
 *
 * The previous result is kept while a new one is computed, so map layers stay
 * rendered during live re-runs instead of flickering.
 */
export function useIsochrone() {
  const requestRef = useRef(0)
  const [state, setState] = useState<IsochroneState>({
    status: 'idle',
    stage: null,
    result: null,
    bands: null,
    polygonizeMs: null,
    error: null,
  })

  const getClient = useCallback(() => {
    sharedClient ??= createIsochroneClient()
    return sharedClient
  }, [])

  const run = useCallback(
    (request: IsochroneRequest, bands: readonly number[]) => {
      const client = getClient()
      const token = ++requestRef.current

      setState((previous) => ({
        ...previous,
        status: 'working',
        stage: 'Starting routing worker',
        error: null,
      }))

      client
        .run(request, bands, {
          onProgress: (_stage, message) => {
            if (requestRef.current !== token) return
            setState((previous) =>
              previous.status === 'working' ? { ...previous, stage: message } : previous,
            )
          },
        })
        .result.then(({ result, bands: contours, polygonizeMs }) => {
          if (requestRef.current !== token) return
          setState({
            status: 'done',
            stage: null,
            result,
            bands: contours,
            polygonizeMs,
            error: null,
          })
        })
        .catch((error: unknown) => {
          if (requestRef.current !== token) return
          setState((previous) => ({
            ...previous,
            status: 'error',
            stage: null,
            error: error instanceof Error ? error.message : String(error),
          }))
        })
    },
    [getClient],
  )

  const cancel = useCallback(() => {
    requestRef.current += 1
    sharedClient?.dispose()
    sharedClient = null
    setState({
      status: 'idle',
      stage: null,
      result: null,
      bands: null,
      polygonizeMs: null,
      error: null,
    })
  }, [])

  return { ...state, run, cancel }
}
