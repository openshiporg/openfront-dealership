import { notFound } from 'next/navigation'

import { loadVehicleDetail } from '../lib/data/vehicle-detail'
import { VehicleDetailPageClient } from './VehicleDetailPageClient'

export async function VehicleDetailPage({ id, fromCompare = false }: { id: string; fromCompare?: boolean }) {
  const initialState = await loadVehicleDetail(id)
  if (initialState.status === 'not-found') notFound()
  return <VehicleDetailPageClient key={id} id={id} initialState={initialState} fromCompare={fromCompare} />
}
