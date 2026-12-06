import { createFileRoute } from '@tanstack/react-router'
import { DealerSignUp } from '@/components/auth/dealer-signup'
import { SEOHead } from '@/components/shared/SEOHead'

export const Route = createFileRoute('/auth/dealer-signup')({
  component: DealerSignUpPage,
})

function DealerSignUpPage() {
  return (
    <>
      <SEOHead
        title="Business Sign Up | 101 Drivers"
        description="Create a free 101 Drivers business account. 101 Drivers is an online marketplace that connects businesses with vetted, insured independent drivers. Get an instant quote at 101drivers.com."
        canonicalUrl="https://101drivers.com/auth/dealer-signup"
      />
      <DealerSignUp />
    </>
  )
}