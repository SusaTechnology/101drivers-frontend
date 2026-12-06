import ReferralTermsPage from '@/components/pages/referral-terms'
import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/referral-terms/')({
  component: RouteComponent,
})

function RouteComponent() {
  return <ReferralTermsPage />
}
