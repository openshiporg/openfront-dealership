import Image from 'next/image'
import Link from 'next/link'
import { ArrowUpRight } from 'lucide-react'
import type { Vehicle } from '../lib/types'
import { formatMileage, formatPrice } from '../lib/format'
import { primaryVehicleImage, vehicleImageUrl, skipImageOptimizer } from '../lib/images'
import { isRepresentativePhoto } from '../lib/photoAttribution'
import { vehicleConditionLabel, vehicleStatus } from '../lib/vehicleStatus'
import { VehiclePhotoPlaceholder } from './VehiclePhotoPlaceholder'

export function ShowroomCard({ vehicle, currencyCode, priority = false }: { vehicle: Vehicle; currencyCode: string; priority?: boolean }) {
  const image = vehicleImageUrl(primaryVehicleImage(vehicle.images))
  const name = [vehicle.year, vehicle.make, vehicle.model].filter(Boolean).join(' ')
  const status = vehicleStatus(vehicle.status)
  const available = vehicle.status === 'available'
  const href = `/inventory/${vehicle.id}`

  return (
    <article className="sf-showroom-card">
      <Link href={href} className="group block">
        <div className="relative aspect-[16/9] overflow-hidden">
          {image ? (
            <Image src={image} alt="" fill unoptimized={skipImageOptimizer(image)} priority={priority} sizes="(min-width: 1152px) 352px, (min-width: 768px) 33vw, 100vw" className="object-cover motion-safe:transition-transform motion-safe:duration-500 motion-safe:group-hover:scale-[1.03]" />
          ) : (
            <VehiclePhotoPlaceholder />
          )}
        </div>
        <div className="p-4">
          {isRepresentativePhoto(image, vehicle) && <p className="sf-muted mb-2 text-xs">Representative photo</p>}
          <div className="sf-eyebrow flex flex-wrap items-center justify-between gap-2">
            <span>{vehicleConditionLabel(vehicle.condition)} · {formatMileage(vehicle.mileage)}</span>
            <span className="inline-flex items-center gap-2">
              <span className="sf-dot" data-tone={status.tone} aria-hidden="true" />
              {status.label}
            </span>
          </div>
          <h3 className="sf-heading mt-2 text-xl group-hover:text-[var(--sf-accent)]">{name}</h3>
          {vehicle.trim && <p className="sf-muted mt-1 text-sm [overflow-wrap:anywhere]">{vehicle.trim}</p>}
        </div>
      </Link>
      <div className="mx-4 mt-auto flex flex-wrap items-center justify-between gap-x-3 border-t border-[var(--sf-rule)] py-2">
        <span className="sf-price text-2xl [overflow-wrap:anywhere]">{formatPrice(vehicle.price, currencyCode)}</span>
        <Link href={available ? `/test-drive?vehicleId=${encodeURIComponent(vehicle.id)}` : href} className="sf-caps inline-flex min-h-11 items-center gap-1 text-xs font-bold text-[var(--sf-accent)] hover:underline">
          {available ? 'Test drive' : 'View details'}<span className="sr-only"> {name}</span>
          <ArrowUpRight className="size-4" aria-hidden="true" />
        </Link>
      </div>
    </article>
  )
}
