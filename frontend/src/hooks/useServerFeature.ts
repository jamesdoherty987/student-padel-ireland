import { useQuery } from '@tanstack/react-query'
import { platformApi } from '../services/api'

export type ServerFeature = 'social_formats' | 'schedule_repack'

/**
 * Whether the server this build talks to can do something newer builds offer.
 * The website and the App Store build can go live before the server is deployed,
 * so options it would refuse are hidden. True until the answer is known.
 */
export function useServerFeature(feature: ServerFeature) {
  const { data } = useQuery({
    queryKey: ['public-config'],
    queryFn: async () => (await platformApi.publicConfig()).data,
    staleTime: 60_000,
  })
  return !data || (data.features || []).includes(feature)
}
