import { createFileRoute } from '@tanstack/react-router'
import { SEOHead } from '@/components/shared/SEOHead'
import { DealerSignIn } from '@/components/auth/DealerSignIn'
import { ThemeProvider } from '@/lib/theme'

export const Route = createFileRoute("/driver-signin/")({
  component: DriverSignInPage,
})

function DriverSignInPage() {
  return (
    <ThemeProvider attribute="class" defaultTheme="light">
      {/* Per-page head (AB5 wording list, item 7): the shell defaults are
          marketplace-worded, but this page gets its own description. */}
      <SEOHead
        title="Driver Sign In | 101 Drivers"
        description="Sign in to browse open requests, book jobs, track your earnings, and manage your driver profile."
        canonicalUrl="https://101drivers.com/driver-signin"
      />
      <DealerSignIn userType="driver" />
    </ThemeProvider>
  )
}
