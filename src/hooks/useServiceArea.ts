import { useCallback } from 'react'
import { useDataMutation, useDataQuery } from '@/lib/tanstack/dataQuery'

/**
 * Service-area pickup check — public, no auth.
 *
 * The admin-drawn polygon (Admin → Service Area) is the single reference
 * for where pickup is allowed. The landing page sends the lat/lng it
 * already resolved via Google Places; the server answers against the
 * CURRENT polygon. The same evaluator gates quote/booking server-side,
 * so a stale or tampered client answer can never widen what is bookable.
 */
export interface ServiceAreaCheckResult {
  inArea: boolean
  polygon: {
    name: string
    coords: [number, number][]
  }
}

export function useServiceAreaCheck() {
  const check = useDataMutation<ServiceAreaCheckResult, { lat: number; lng: number }>({
    apiEndPoint: `${import.meta.env.VITE_API_URL}/api/public/service-area/check`,
    method: 'POST',
    onSuccessInvalidate: false,
    publicEndpoint: true,
    fetchWithoutRefresh: true,
    successMessage: '',
  })

  const checkServiceArea = useCallback(
    (lat: number, lng: number): Promise<ServiceAreaCheckResult | null> =>
      check.mutateAsync({ lat, lng }),
    [check]
  )

  return { checkServiceArea, isChecking: check.isPending }
}
// The active polygon for MAP DRAWING on the landing page — public GET.
export function useServiceAreaPolygon() {
  return useDataQuery<ServiceAreaCheckResult['polygon']>({
    apiEndPoint: `${import.meta.env.VITE_API_URL}/api/public/service-area`,
    noFilter: true,
    publicEndpoint: true,
    fetchWithoutRefresh: true,
    staleTime: 60 * 1000,
  })
}
