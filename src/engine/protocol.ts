import type {
  IsochroneRequest,
  IsochroneResponse,
  ProgressStage,
} from './isochrone'
import type { IsochroneFeatureCollection } from './polygonize'

export interface WorkerRequest {
  type: 'isochrone'
  id: number
  request: IsochroneRequest
  /** Time bands in minutes to polygonize. */
  bands: number[]
}

export interface WorkerProgressMessage {
  type: 'progress'
  id: number
  stage: ProgressStage
  message: string
}

export interface WorkerResultMessage {
  type: 'result'
  id: number
  result: IsochroneResponse
  bands: IsochroneFeatureCollection
  polygonizeMs: number
}

export interface WorkerErrorMessage {
  type: 'error'
  id: number
  message: string
}

export type WorkerResponse =
  | WorkerProgressMessage
  | WorkerResultMessage
  | WorkerErrorMessage
