import {
  BedDouble,
  BedSingle,
  House,
  MapPin,
  MoonStar,
  Tent,
  Users,
  type LucideIcon,
} from 'lucide-react'

import type { Stay } from '@/api/client'
import { lucideIconHtml } from '@/lib/lucide-icon-html'

export type StayType = Stay['stay_type']

export const STAY_TYPES: readonly { value: StayType; label: string; icon: LucideIcon }[] = [
  { value: 'HOTEL', label: 'Hotel', icon: BedDouble },
  { value: 'RENTAL', label: 'Apartment or rental', icon: House },
  { value: 'HOSTEL', label: 'Hostel', icon: BedSingle },
  { value: 'CAMPING', label: 'Camping', icon: Tent },
  { value: 'FRIENDS', label: 'With friends or family', icon: Users },
  { value: 'OVERNIGHT_TRAVEL', label: 'Overnight travel', icon: MoonStar },
  { value: 'OTHER', label: 'Other', icon: MapPin },
]

export function stayTypeInfo(type: StayType) {
  return STAY_TYPES.find((item) => item.value === type) ?? STAY_TYPES[STAY_TYPES.length - 1]!
}

const iconMarkup = new Map<StayType, string>()

/** The stay type's icon as SVG markup, for the map's HTML pins (same icon as in the form). */
export function stayTypeIconHtml(type: StayType): string {
  const cached = iconMarkup.get(type)
  if (cached !== undefined) return cached
  const markup = lucideIconHtml(stayTypeInfo(type).icon, 15)
  iconMarkup.set(type, markup)
  return markup
}
