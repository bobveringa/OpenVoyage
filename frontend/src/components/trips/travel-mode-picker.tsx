import { Ban, Sparkles } from 'lucide-react'
import type { ReactNode } from 'react'

import type { TravelMode } from '@/api/client'
import { cn } from '@/lib/utils'
import { getTravelModeIcon } from '@/pages/trip-detail/planning-utils'
import { getTravelModeLabel } from '@/pages/trip-detail/shared-utils'

const PICKABLE_MODES: readonly TravelMode[] = [
  'WALK', 'BIKE', 'CAR', 'TRAIN', 'BUS', 'FERRY', 'MOTORCYCLE', 'FLIGHT', 'OTHER',
]

/**
 * The transport mode choice for a stretch of GPS route, in the editor and on
 * the map. "Automatic" (null) hands the stretch back to detection; "No mode"
 * keeps it without an icon.
 */
export function TravelModePicker({
  columns = 2,
  current,
  disabled = false,
  label = 'Transport mode',
  onPick,
}: {
  columns?: 2 | 3
  /** The stretch's mode now; a USER mode marks that option as chosen. */
  current?: { travelMode: TravelMode; source: 'AUTO' | 'USER' } | null
  disabled?: boolean
  label?: string
  onPick: (travelMode: TravelMode | null) => void
}) {
  const chosen = current?.source === 'USER' ? current.travelMode : current ? null : undefined
  const option = (key: string, text: string, icon: ReactNode, value: TravelMode | null) => (
    <button
      aria-pressed={chosen === value}
      className={cn(
        'flex min-h-11 items-center gap-2 rounded-lg border border-border px-2.5 text-left text-sm transition-colors',
        'hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
        chosen === value && 'border-primary bg-primary/10 font-medium',
      )}
      disabled={disabled}
      key={key}
      onClick={() => onPick(value)}
      type="button"
    >
      {icon}
      {text}
    </button>
  )
  return (
    <div aria-label={label} className={cn('grid gap-1.5', columns === 3 ? 'grid-cols-3' : 'grid-cols-2')} role="group">
      {option('automatic', 'Automatic', <Sparkles aria-hidden="true" className="size-4 shrink-0" />, null)}
      {PICKABLE_MODES.map((mode) => {
        const Icon = getTravelModeIcon(mode)
        return option(mode, getTravelModeLabel(mode), <Icon aria-hidden="true" className="size-4 shrink-0" />, mode)
      })}
      {option('none', 'No mode', <Ban aria-hidden="true" className="size-4 shrink-0" />, 'UNKNOWN')}
    </div>
  )
}
