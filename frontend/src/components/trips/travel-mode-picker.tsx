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
 * keeps it without an icon. The `icons` variant is a compact grid of icon
 * buttons for the map; `tiles` labels each icon, at touch size, for phones.
 */
export function TravelModePicker({
  current,
  disabled = false,
  label = 'Transport mode',
  onPick,
  variant = 'list',
}: {
  /** The stretch's mode now; a USER mode marks that option as chosen. */
  current?: { travelMode: TravelMode; source: 'AUTO' | 'USER' } | null
  disabled?: boolean
  label?: string
  onPick: (travelMode: TravelMode | null) => void
  variant?: 'list' | 'icons' | 'tiles'
}) {
  const chosen = current?.source === 'USER' ? current.travelMode : current ? null : undefined
  const compact = variant === 'icons'
  const tiles = variant === 'tiles'
  const option = (key: string, text: string, icon: ReactNode, value: TravelMode | null) => (
    <button
      aria-label={compact ? text : undefined}
      aria-pressed={chosen === value}
      className={cn(
        'flex items-center rounded-lg border border-border transition-colors',
        'hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
        compact && 'size-9 justify-center',
        tiles && 'min-h-14 flex-col justify-center gap-1 px-1 text-xs leading-tight',
        variant === 'list' && 'min-h-11 gap-2 px-2.5 text-left text-sm',
        chosen === value && 'border-primary bg-primary/10 font-medium text-primary',
      )}
      disabled={disabled}
      key={key}
      onClick={() => onPick(value)}
      title={compact ? text : undefined}
      type="button"
    >
      {icon}
      {compact ? null : text}
    </button>
  )
  return (
    <div aria-label={label} className={cn('grid gap-1.5', compact ? 'grid-cols-6' : tiles ? 'grid-cols-4' : 'grid-cols-2')} role="group">
      {option('automatic', 'Automatic', <Sparkles aria-hidden="true" className="size-4 shrink-0" />, null)}
      {PICKABLE_MODES.map((mode) => {
        const Icon = getTravelModeIcon(mode)
        return option(mode, getTravelModeLabel(mode), <Icon aria-hidden="true" className="size-4 shrink-0" />, mode)
      })}
      {option('none', 'No mode', <Ban aria-hidden="true" className="size-4 shrink-0" />, 'UNKNOWN')}
    </div>
  )
}
