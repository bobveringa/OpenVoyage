import type { LucideIcon } from 'lucide-react'

type IconNode = [string, Record<string, string | number>][]
type IconElement = { props?: { icon?: { node?: IconNode } } }

function escapeAttribute(value: string | number) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}

/** The icon's shapes, read from the element a lucide icon returns: no rendering needed. */
function iconNode(icon: LucideIcon): IconNode {
  const render = (icon as unknown as { render?: (props: object, ref: null) => IconElement }).render
  return render?.({}, null)?.props?.icon?.node ?? []
}

/** A lucide icon as SVG markup, for Leaflet's HTML markers. */
export function lucideIconHtml(icon: LucideIcon, size: number, strokeWidth = 2.2): string {
  const shapes = iconNode(icon).map(([tag, attributes]) => {
    const pairs = Object.entries(attributes)
      .filter(([name]) => name !== 'key')
      .map(([name, value]) => `${name.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase())}="${escapeAttribute(value)}"`)
    return `<${tag} ${pairs.join(' ')}/>`
  }).join('')
  return `<svg aria-hidden="true" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" `
    + `stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round">${shapes}</svg>`
}
