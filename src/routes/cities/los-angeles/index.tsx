import CityLosAngelesPage from '@/components/pages/city-los-angeles'
import { createFileRoute } from '@tanstack/react-router'

// /cities/los-angeles — rebuilt as a repo-managed page (AB5 list, item 13).
// The old version was a hand-placed static file on the hosting with
// carrier wording, $1.80 per-mile figures and dead nearby-city links.
export const Route = createFileRoute('/cities/los-angeles/')({
  component: RouteComponent,
})

function RouteComponent() {
  return <CityLosAngelesPage />
}
