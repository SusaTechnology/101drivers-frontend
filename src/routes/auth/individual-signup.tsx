import { createFileRoute } from '@tanstack/react-router'
import { IndividualSignUp } from '@/components/auth/individual-signup'
import { SEOHead } from '@/components/shared/SEOHead'

export const Route = createFileRoute('/auth/individual-signup')({
  component: IndividualSignUpPage,
})

function IndividualSignUpPage() {
  return (
    <>
      <SEOHead
        title="Individual Sign Up | 101 Drivers"
        description="Sign up for a free account to post vehicle pickup requests, save addresses, and track status. Or get an instant quote and book as a guest, no account required."
        canonicalUrl="https://101drivers.com/auth/individual-signup"
      />
      <IndividualSignUp />
    </>
  )
}
