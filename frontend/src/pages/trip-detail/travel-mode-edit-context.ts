import { createContext } from 'react'

import type { TravelMode } from '@/api/client'
import type { ModeBadgeEdit } from './trip-map-mode-badges'

/**
 * Lets the travel map correct a stretch's transport mode. Provided only for
 * members who may manage tracking; the timeline's `edit` ranges are only sent
 * to them as well.
 */
export type TravelModeEditing = {
  changeTravelMode: (edit: ModeBadgeEdit, travelMode: TravelMode | null) => Promise<void>
  /** Opens the stretch's recording in the editor, with the stretch selected. */
  openRecording: (edit: ModeBadgeEdit) => void
}

export const TravelModeEditContext = createContext<TravelModeEditing | null>(null)
