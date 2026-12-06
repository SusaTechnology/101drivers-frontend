import TestReferralLookupPage from '@/components/pages/TestReferralLookupPage'
import { createFileRoute } from '@tanstack/react-router'

// Public alias for /test-referral — the owner refers to this page as
// /referral (the code-lookup landing). Both URLs render the same page;
// existing shared links keep using /test-referral/CODE.
export const Route = createFileRoute('/referral/')({
  component: RouteComponent,
})

function RouteComponent() {
  return <TestReferralLookupPage />
}
