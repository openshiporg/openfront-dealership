import Image from 'next/image'
import Link from 'next/link'
import { CalendarCheck, CarFront, ChevronRight, CircleDollarSign, MapPin } from 'lucide-react'
import { fetchGraphQL } from '@/features/storefront/lib/data/graphql-client'
import { GET_VEHICLES, GET_VEHICLES_COUNT } from '@/features/storefront/lib/data/queries'
import { Vehicle } from '@/features/storefront/lib/types'
import { Container } from '../components/Container'
import { HeroSearch, HeroSearchCompact } from '../components/HeroSearch'
import { ShowroomCard } from '../components/ShowroomCard'
import { loadHomeQuery, selectHomeFeaturedVehicles, selectHomeInventoryCount } from '../lib/data/home-inventory'
import { loadStorefrontBusiness } from '../lib/data/storefront-business'
import { createStorefrontBusiness, type StorefrontBusiness } from '../lib/business'

const HERO_PHOTO = '/images/showroom-dusk.jpg'

async function getFeaturedVehicles() {
  return loadHomeQuery(
    () => fetchGraphQL<unknown>(GET_VEHICLES, {
      where: { status: { equals: 'available' } },
      orderBy: [{ year: 'desc' }],
      // The public list includes held vehicles. Prefer bookable cars on the first page.
      take: 12,
    }),
    selectHomeFeaturedVehicles<Vehicle>,
  )
}

async function getInventoryCount() {
  return loadHomeQuery(
    () => fetchGraphQL<unknown>(GET_VEHICLES_COUNT, {
      where: { status: { equals: 'available' } },
    }),
    selectHomeInventoryCount,
  )
}

// "Springfield, VA, 22150" -> "Springfield"
function cityOf(business: StorefrontBusiness) {
  return business.addressLine2.split(',')[0]?.trim() || ''
}

function heroCopy(business: StorefrontBusiness) {
  const title = business.homepageTitle.trim()
  const custom = title && title !== business.fullName && title !== business.shortName
  const city = cityOf(business)
  const address = [business.addressLine1, business.addressLine2].filter(Boolean).join(', ')
  return {
    lead: custom ? title : 'Find your next drive:',
    accent: custom ? '' : city ? `In ${city}.` : `${business.shortName}.`,
    sub: business.homepageDescription || [business.fullName, address].filter(Boolean).join('. '),
  }
}

const STRIP = [
  { title: 'Financing available', action: 'Estimate your payment', href: '/financing' },
  { title: 'Sell us your car', action: 'Get a free offer', href: '/trade-in' },
  { title: 'Your test drive awaits', action: 'Book now', href: '/test-drive' },
]

const QUICK = [
  { href: '/financing', label: 'Financing', icon: CircleDollarSign },
  { href: '/trade-in', label: 'Trade in', icon: CarFront },
  { href: '/test-drive', label: 'Test drive', icon: CalendarCheck },
]

function InventoryState({ state }: { state: 'unavailable' | 'empty' }) {
  return (
    <div className="sf-well flex flex-col items-start gap-4 p-6 sm:flex-row sm:items-center sm:justify-between" role={state === 'unavailable' ? 'alert' : undefined}>
      <p className="sf-title-line font-semibold">
        <span className="sf-dot" data-tone={state === 'unavailable' ? 'bad' : undefined} aria-hidden="true" />
        {state === 'unavailable' ? 'Inventory couldn\u2019t be loaded.' : 'No vehicles listed'}
      </p>
      {state === 'unavailable' ? (
        <Link href="/" prefetch={false} className="sf-btn sf-btn-ghost sf-btn-sm">Retry</Link>
      ) : (
        <Link href="/contact" className="sf-btn sf-btn-ghost sf-btn-sm">Contact sales</Link>
      )}
    </div>
  )
}

export async function HomePage() {
  const [featured, inventoryCount, settings] = await Promise.all([
    getFeaturedVehicles(),
    getInventoryCount(),
    loadStorefrontBusiness(),
  ])
  const business = settings.status === 'ready' ? settings.business : createStorefrontBusiness()
  const vehicles = featured.status === 'ready' ? featured.value
    .slice()
    .sort((a, b) => Number(b.status === 'available') - Number(a.status === 'available'))
    .slice(0, 3) : []
  const count = inventoryCount.status === 'ready' ? inventoryCount.value : null
  const copy = heroCopy(business)
  const inventoryState = featured.status === 'unavailable' ? 'unavailable' : vehicles.length === 0 ? 'empty' : null
  const city = cityOf(business)

  return (
    <div className="sf-home" data-flush-end>
      <section className="relative overflow-hidden">
        <Image src={HERO_PHOTO} alt="" fill priority sizes="100vw" className="object-cover object-[78%_55%] md:object-[60%_55%]" />
        <span className="sf-hero-shade" aria-hidden="true" />
        <Container className="relative py-6 md:pb-6 md:pt-10">
          <h1 className="sf-display sf-hero-title">
            {copy.lead}
            {copy.accent && <span className="block text-[var(--sf-accent)]">{copy.accent}</span>}
          </h1>
          {copy.sub && <p className="mt-3 max-w-lg text-sm leading-relaxed md:text-base">{copy.sub}</p>}
          <div className="mt-8 hidden md:block"><HeroSearch /></div>
          <div className="mt-5 md:hidden"><HeroSearchCompact /></div>
        </Container>
      </section>

      <section className="pb-6 md:pt-4">
        <Container>
          <nav aria-label="Shopping tools" className="grid grid-cols-3 gap-2 border-b border-[var(--sf-rule)] py-2 md:hidden">
            {QUICK.map(({ href, label, icon: Icon }) => (
              <Link key={href} href={href} className="sf-quick-tile">
                <Icon className="size-5" strokeWidth={1.6} aria-hidden="true" />
                {label}
              </Link>
            ))}
          </nav>
          <div className="my-3 flex flex-wrap items-center justify-between gap-x-3">
            <h2 className="sf-heading text-2xl md:text-3xl">Featured vehicles</h2>
            <Link href="/inventory" className="sf-caps inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-[var(--sf-accent)] hover:underline">
              View all{count !== null && count > 0 ? ` (${count})` : ''}
              <ChevronRight className="size-4" aria-hidden="true" />
            </Link>
          </div>
          {inventoryState ? (
            <InventoryState state={inventoryState} />
          ) : (
            <div className="grid gap-5 md:grid-cols-3">
              {vehicles.map((vehicle, index) => (
                <ShowroomCard key={vehicle.id} vehicle={vehicle} currencyCode={business.currencyCode} priority={index < 3} />
              ))}
            </div>
          )}

          <div className="mt-8 hidden grid-cols-3 border-t pt-6 md:grid" style={{ borderColor: 'var(--sf-rule)' }}>
            {STRIP.map((item, index) => (
              <div key={item.href} className={`min-w-0 ${index > 0 ? 'border-l pl-11' : ''}`} style={{ borderColor: 'var(--sf-rule)' }}>
                <h3 className="sf-caps text-[0.875rem] font-medium">{item.title}</h3>
                <Link href={item.href} className="mt-1 inline-flex items-center gap-2 text-[0.9375rem] hover:text-[var(--sf-accent)]" style={{ color: 'var(--sf-ink-2)' }}>
                  {item.action}
                  <ChevronRight className="size-4" style={{ color: 'var(--sf-accent)' }} aria-hidden="true" />
                </Link>
              </div>
            ))}
          </div>
          <div className="mt-6 md:hidden">
            <section className="sf-visit-card" aria-labelledby="home-visit">
              <Image src={HERO_PHOTO} alt="" fill sizes="(max-width: 767px) 100vw, 1px" className="object-cover object-[88%_60%]" />
              <span className="sf-visit-shade" aria-hidden="true" />
              <div className="relative max-w-[70%] px-4 py-3">
                <h2 id="home-visit" className="sf-display text-[1.25rem] leading-[0.95]" style={{ fontStretch: '100%' }}>
                  <span className="block" style={{ color: 'var(--sf-accent)' }}>{city ? `Visit ${city}` : 'Visit us'}</span>
                  <span className="mt-0.5 block text-[1.0625rem]">{business.fullName}</span>
                </h2>
                {(business.addressLine1 || business.addressLine2) && (
                  <a href={business.directionsHref || '/contact'} target={business.directionsHref ? '_blank' : undefined} rel="noreferrer" className="mt-1.5 flex min-h-11 items-center gap-1.5 text-[0.8125rem] leading-snug">
                    <MapPin className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      {business.addressLine1 && <span className="block">{business.addressLine1}</span>}
                      {business.addressLine2 && <span className="block">{business.addressLine2}</span>}
                    </span>
                  </a>
                )}
              </div>
            </section>
          </div>
        </Container>
      </section>
    </div>
  )
}
