import TestReferralPage from '@/components/pages/TestReferralPage'
import { createFileRoute } from '@tanstack/react-router'

// Public alias for /test-referral/$code — the owner refers to the invite
// page as /referral/{code}. Both URLs render the same page; existing
// shared links (QR codes etc.) keep using /test-referral/CODE.
export const Route = createFileRoute('/referral/$code/')({
  component: RouteComponent,
})

function RouteComponent() {
  const { code } = Route.useParams()
  return <TestReferralPage code={code} />
}
