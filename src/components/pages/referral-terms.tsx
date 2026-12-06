/**
 * ReferralTermsPage — public Referral Program Terms page (/referral-terms).
 *
 * Renders the admin-managed referral terms content from
 * GET /api/content/referral-terms. The row stores { published, content }
 * and is PUBLISH-GATED: until the admin flips "published" in the content
 * editor (after legal review), the public sees a placeholder that restates
 * the reward schedule shown on the referral cards — the formal terms
 * document itself is not published until then.
 *
 * Linked from: the referral cards (customer + driver), the /referral and
 * /referral/:code pages ("Learn more"), and the Terms page referrals block.
 */
import React, { useState, useEffect } from 'react'
import { Link } from '@tanstack/react-router'
import DOMPurify from 'dompurify'
import { Gift, CheckCircle, Info, Menu, X, ArrowRight, FileSearch } from 'lucide-react'
import { Card, CardContent, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { SEOHead } from '../shared/SEOHead'
import { SiteFooter } from '../shared/SiteFooter'
import { useRequestDelivery } from '@/hooks/useRequestDelivery'

const API_BASE = import.meta.env.VITE_API_URL

export default function ReferralTermsPage() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const { requestDelivery } = useRequestDelivery()
  const [content, setContent] = useState<string | null>(null)
  const [published, setPublished] = useState(false)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    fetch(`${API_BASE}/api/content/referral-terms`)
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (data?.published && typeof data.content === 'string' && data.content) {
          setContent(data.content)
          setPublished(true)
        }
      })
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [])

  const Header = () => (
    <header className="sticky top-0 z-50 w-full bg-white/85 dark:bg-slate-950/80 backdrop-blur-md border-b border-slate-200 dark:border-slate-800" style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}>
      <div className="max-w-[1440px] mx-auto px-6 lg:px-8 h-20 flex items-center justify-between">
        <div className="flex items-center gap-10">
          <Link to="/" className="flex items-center" aria-label="101 Drivers">
            <div className="w-14 h-14 lg:w-16 lg:h-16 rounded-2xl overflow-hidden bg-black flex items-center justify-center shadow-lg shadow-black/10 border border-slate-200">
              <img src="/assets/101drivers-logo.jpg" alt="101 Drivers" className="w-full h-full object-cover" />
            </div>
          </Link>
          <nav className="hidden md:flex items-center gap-8">
            <Link to="/" className="text-sm font-semibold text-slate-600 dark:text-slate-400 hover:text-lime-500 transition-colors">Home</Link>
            <Link to="/about" className="text-sm font-semibold text-slate-600 dark:text-slate-400 hover:text-lime-500 transition-colors">About</Link>
            <Link to="/privacy" className="text-sm font-semibold text-slate-600 dark:text-slate-400 hover:text-lime-500 transition-colors">Privacy</Link>
            <Link to="/terms" className="text-sm font-semibold text-slate-600 dark:text-slate-400 hover:text-lime-500 transition-colors">Terms</Link>
          </nav>
        </div>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={requestDelivery}
            className="inline-flex items-center gap-2 bg-lime-500 text-slate-950 hover:bg-lime-600 px-6 py-2.5 rounded-full text-sm hover:shadow-lg hover:shadow-lime-500/20 transition-all font-extrabold"
          >
            Request a Delivery
            <ArrowRight className="h-4 w-4" />
          </button>
          <Button
            variant="outline"
            size="icon"
            className="md:hidden"
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
          >
            <span className="sr-only">Open menu</span>
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </Button>
        </div>
      </div>
      {mobileMenuOpen && (
        <div className="md:hidden border-t border-slate-200 dark:border-slate-800">
          <div className="max-w-[1440px] mx-auto px-6 py-4 flex flex-col gap-3">
            <Link to="/" className="text-sm font-semibold text-slate-700 dark:text-slate-300 hover:text-lime-500 transition-colors">Home</Link>
            <Link to="/about" className="text-sm font-semibold text-slate-700 dark:text-slate-300 hover:text-lime-500 transition-colors">About</Link>
            <Link to="/privacy" className="text-sm font-semibold text-slate-700 dark:text-slate-300 hover:text-lime-500 transition-colors">Privacy</Link>
            <Link to="/terms" className="text-sm font-semibold text-slate-700 dark:text-slate-300 hover:text-lime-500 transition-colors">Terms</Link>
            <button
              type="button"
              onClick={() => { setMobileMenuOpen(false); requestDelivery(); }}
              className="mt-2 inline-flex items-center justify-center gap-2 px-5 py-3 rounded-2xl text-sm font-black bg-lime-500 text-slate-950 hover:opacity-95 transition"
            >
              Request a Delivery
            </button>
          </div>
        </div>
      )}
    </header>
  )

  // The reward schedule shown while the formal document is unpublished —
  // identical to the copy on the referral cards, so the public message
  // never drifts from the program.
  const RewardSchedule = () => (
    <ul className="mt-4 space-y-2.5 text-sm list-disc pl-5 text-slate-600 dark:text-slate-300">
      <li>
        <span className="font-bold text-slate-900 dark:text-white">$10.00</span> when a business
        customer you refer completes their first paid delivery, up to{' '}
        <span className="font-bold text-slate-900 dark:text-white">$300.00</span> per rolling 30 days.
        The $300.00 cap applies to business referrals only.
      </li>
      <li>
        <span className="font-bold text-slate-900 dark:text-white">$5.00</span> when a personal
        customer you refer completes their first paid delivery.
      </li>
      <li>
        <span className="font-bold text-slate-900 dark:text-white">$50.00</span> when an
        independent driver you refer signs up and completes their 5th booked job.
      </li>
    </ul>
  )

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950">
      <SEOHead
        title="Referral Program Terms | 101 Drivers"
        description="Referral rewards are paid to the person who shared the code: $10 per referred business customer after their first paid delivery (up to $300 per rolling 30 days, business referrals only), $5 per referred personal customer, and $50 when an independent driver you refer signs up and completes their 5th booked job."
        canonicalUrl="https://101drivers.com/referral-terms"
      />
      <Header />

      <main className="w-full max-w-[1024px] mx-auto px-6 lg:px-8 py-10 lg:py-14">
        {published && content ? (
          <div
            className="content-editor-output max-w-none"
            dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(content) }}
          />
        ) : (
          <Card className="border-slate-200 dark:border-slate-800 rounded-3xl hover:shadow-xl transition-shadow">
            <CardContent className="p-7 sm:p-10">
              <div className="flex items-start gap-4">
                <div className="w-12 h-12 rounded-2xl bg-lime-500/15 flex items-center justify-center shrink-0">
                  <Gift className="h-6 w-6 text-lime-500" />
                </div>
                <div>
                  <CardTitle className="text-3xl sm:text-4xl font-black text-slate-900 dark:text-white">
                    Referral Program Terms
                  </CardTitle>
                  <p className="text-sm text-slate-600 dark:text-slate-400 mt-2">
                    101 Drivers is a marketplace. Referral rewards are paid to the person who
                    shared the referral code — not to the person who signs up with it.
                  </p>
                </div>
              </div>

              {!loading && (
                <div className="mt-8">
                  <h2 className="text-lg font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                    <FileSearch className="h-5 w-5 text-lime-500" />
                    Current reward schedule
                  </h2>
                  <RewardSchedule />
                </div>
              )}

              <div className="mt-8 p-4 rounded-2xl bg-amber-50 dark:bg-amber-900/10 border border-amber-100 dark:border-amber-900/30 flex gap-3">
                <Info className="h-5 w-5 text-amber-500 shrink-0" />
                <p className="text-[11px] text-amber-900 dark:text-amber-200 leading-normal font-medium">
                  The full Referral Program Terms are being finalized and will be published on
                  this page. Until then, the reward schedule above matches what the referral
                  cards show across the platform.
                </p>
              </div>

              <div className="mt-6 space-y-2 text-xs text-slate-500 dark:text-slate-400">
                <p className="flex items-start gap-2">
                  <CheckCircle className="h-3.5 w-3.5 text-slate-400 mt-0.5 shrink-0" />
                  Rewards are paid only while the referral program is active and are subject to
                  per-referral time windows and eligibility rules.
                </p>
              </div>

              <div className="pt-3 mt-4 flex flex-col sm:flex-row gap-3">
                <Link
                  to="/terms"
                  className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-2xl font-extrabold border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 hover:bg-slate-50 dark:hover:bg-slate-900 transition"
                >
                  Back to Terms
                </Link>
                <Link
                  to="/"
                  className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-2xl bg-lime-500 text-slate-950 hover:bg-lime-600 hover:shadow-lg hover:shadow-lime-500/20 transition font-extrabold"
                >
                  Go to Home
                  <ArrowRight className="h-4 w-4" />
                </Link>
              </div>
            </CardContent>
          </Card>
        )}
      </main>

      <SiteFooter />
    </div>
  )
}
