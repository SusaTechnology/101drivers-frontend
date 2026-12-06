import { createFileRoute } from '@tanstack/react-router'
import { DealerSignIn } from '@/components/auth/DealerSignIn'
import { SEOHead } from '@/components/shared/SEOHead'
import { ThemeProvider } from '@/lib/theme'

export const Route = createFileRoute('/auth/dealer-signin')({
  component: DealerSignInPage,
})

function DealerSignInPage() {
  return (
    <ThemeProvider attribute="class" defaultTheme="light">
      <SEOHead
        title="Business Sign In | 101 Drivers"
        description="Sign in to your 101 Drivers business account to post vehicle pickup requests, track their status, and manage your account."
        canonicalUrl="https://101drivers.com/auth/dealer-signin"
      />
      <DealerSignIn userType="dealer" />
    </ThemeProvider>
  )
}
