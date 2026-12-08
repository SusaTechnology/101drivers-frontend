import React, { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { WhatsAppSupportButton } from '@/components/shared/WhatsAppSupportButton'
import { SiteFooter } from '@/components/shared/SiteFooter'
import { Badge } from '@/components/ui/badge'
import { Separator } from '@/components/ui/separator'
import {
  ArrowLeft,
  ArrowRight,
  Menu,
  X,
  HelpCircle,
  Car,
  Truck,
  MapPin,
  Phone,
  Mail,
  MessageSquare,
  Shield,
  Clock,
  CreditCard,
  FileText,
  CheckCircle,
  Package,
  User,
  Users,
  Route,
  AlertCircle,
  BookOpen,
  Settings,
  Star,
} from 'lucide-react'
import { SEOHead } from '../shared/SEOHead'

// FAQ data
export const customerFaqs = [
  {
    question: 'How do I request a vehicle delivery?',
    answer: 'Enter your pickup and drop-off addresses at 101drivers.com, get an instant quote, then proceed to book. After an independent driver books the request, you receive a tracking link by email (SMS optional).',
  },
  {
    question: 'What areas do you serve?',
    answer: '101 Drivers is currently available in California only. Both pickup and drop-off locations must be within California.',
  },
  {
    question: 'How is the price calculated?',
    answer: 'Pricing is based on the driving distance between pickup and drop-off locations, plus a base fee, insurance fee, and transaction fee. You get an instant quote before committing.',
  },
  {
    question: 'Can I schedule a delivery for a specific time?',
    answer: 'Yes! When creating a delivery, you can choose your preferred pickup or drop-off time window. You\'ll see available time windows when you post the request.',
  },
  {
    question: 'What happens after I book a delivery?',
    answer: 'Once submitted, your request is posted to the marketplace. An independent driver chooses to book the job, and you\'ll receive a tracking link to follow it in real time.',
  },
  {
    question: 'Do I need to use a dashcam?',
    answer: 'Yes. Independent drivers on the marketplace use a dashcam, and the video records during the trip.',
  },
  {
    question: 'Do you handle long-distance deliveries?',
    answer: 'Yes. Businesses can post local and longer-distance requests, as long as both pickup and drop-off are in California.',
  },
  {
    question: 'Can I schedule a delivery for later?',
    answer: 'Yes. Post the request in advance so an independent driver can choose to book it.',
  },
  {
    question: 'How do I cancel a delivery?',
    answer: 'You can cancel a delivery from your dashboard as long as it hasn\'t been picked up yet. Active deliveries (already in transit) cannot be cancelled — please contact support instead.',
  },
  {
    question: 'Is my vehicle insured during delivery?',
    answer: 'Yes. Every delivery includes an insurance fee that covers the vehicle during transit. Refer to our Terms of Service for full coverage details.',
  },
  {
    question: 'What payment methods do you accept?',
    answer: 'We accept online payments at the time of booking. For business accounts, postpaid invoicing may be available upon approval.',
  },
]

export const driverFaqs = [
  {
    question: 'How do I join as an independent driver?',
    answer: 'Sign up on the driver registration page, complete vetting, and then you can browse requests and book the ones you want.',
  },
  {
    question: 'How do I find and accept deliveries?',
    answer: 'Once approved, browse the job feed on your dashboard. Available deliveries are shown with distance, pay estimate, and pickup time. Tap "Book" to accept a job.',
  },
  {
    question: 'How much can I earn per delivery?',
    answer: 'Payouts are shown upfront before you book. Most deliveries are scheduled in advance, so you can clearly see how much you\'ll make and plan your routes and earnings accordingly.',
  },
  {
    question: 'If I deliver a car from A to B, how do I get back?',
    answer: 'You plan your own routes. Since most jobs are in the greater Los Angeles and Southern California area, the app helps you find the next available pickup nearby so you can stay efficient and minimize deadhead miles. Many drivers use public transport or occasional Uber between jobs.',
  },
  {
    question: 'Do I need to use my own car?',
    answer: 'No. You don\'t need your own car for this job. You\'re only driving the customer\'s vehicle from pickup to drop-off, so you have no car expenses.',
  },
  {
    question: 'Am I insured while delivering?',
    answer: 'Yes. All drivers are fully insured by 101 Drivers Inc. from the moment you start the delivery until it is completed.',
  },
  {
    question: 'As a driver, what happens after I start a delivery?',
    answer: 'Once you start the delivery, make sure your dashcam is recording, keep your phone screen on, and follow the exact route shown on the map. This is very important for insurance purposes.',
  },
  {
    question: 'What is the pickup checklist?',
    answer: 'Before starting a trip, you must: (1) get the 4-digit authorization PIN from the customer, (2) confirm you are at the vehicle, (3) take 6 photos of the vehicle clockwise — Left Front Corner, Right Front Corner, Passenger Side, Right Rear Corner, Left Rear Corner, Driver\'s Side, (4) take ONE dashboard/touchscreen photo that clearly shows the fuel gauge or battery charge level (the vehicle must have at least half a tank or half charge), and (5) enter the current odometer reading and the last 4 digits of the VIN. All steps are required.',
  },
  {
    question: 'Do I need to take a picture of the fuel/charge level?',
    answer: 'Yes. The vehicle must have at least half a tank of gas or half battery charge. Always take a clear photo of the dashboard or touchscreen showing the fuel gauge or charge indicator before starting delivery. For Teslas and other EVs, the touchscreen counts as the dashboard — make sure the battery charge level is clearly visible.',
  },
  {
    question: 'What is the drop-off checklist?',
    answer: 'At drop-off, record the final odometer reading (must be higher than pickup), and take 6 photos showing the vehicle at the destination. Complete the trip to trigger payment.',
  },
  {
    question: 'How and when do I get paid?',
    answer: 'Payment is processed automatically after trip completion. Your share is calculated based on the delivery fee minus platform and insurance fees. Payouts are managed by the 101 Drivers team.',
  },
  {
    question: 'Can I set my preferred areas?',
    answer: 'Yes! Go to your preferences to set your home city, preferred radius, and district preferences. The job feed prioritizes deliveries near your location.',
  },
  {
    question: 'How do I change my profile picture?',
    answer: 'Your profile picture must be a clear, front-facing photo with no sunglasses or hats. If you need to update it, please contact customer support — changes can only be made in person.',
  },
  {
    question: 'What if there\'s an issue during delivery?',
    answer: 'Use the "Report Issue" button on your active delivery screen to submit a support request immediately. Our operations team will assist you.',
  },
  {
    question: 'Can I cancel a delivery I already accepted?',
    answer: 'If you need to step away from a job you booked, report it in the app so the request can go back on the marketplace for another independent driver to book.',
  },
]

// ── AB5 wording guard ────────────────────────────────────────────────
// The live FAQ rows come from the CMS content editor (help-customer /
// help-driver). Until those rows are re-edited, they still carry the old
// carrier wording — this map rewrites the known-bad sentences at render
// time so the page AND the FAQPage JSON-LD always show approved wording.
// Once the rows are fixed in the editor, every replace simply no-ops.
const AB5_FAQ_REWRITES: Array<[RegExp, string]> = [
  [/Once submitted, your delivery is immediately visible to our driver marketplace\. An available driver will accept the gig,/g,
   'Once submitted, your request is posted to the marketplace. An independent driver chooses to book the job,'],
  [/to monitor the delivery in real-time\./g, 'to follow it in real time.'],
  [/Yes, all our drivers have a dashcam on\./g,
   'Yes. Independent drivers on the marketplace use a dashcam, and the video records during the trip.'],
  [/Yes, we handle both local and long-distance deliveries, but only within California\./g,
   'Yes. Businesses can post local and longer-distance requests, as long as both pickup and drop-off are in California.'],
  [/Yes, just make sure you request the delivery in advance so we can schedule it properly\./g,
   'Yes. Post the request in advance so an independent driver can choose to book it.'],
  [/We'll show you available slots based on our scheduling policies\./g,
   "You'll see available time windows when you post the request."],
  [/We currently operate in California only\./g, '101 Drivers is currently available in California only.'],
  [/Drivers cannot cancel deliveries directly\.[^']*?reassign the delivery\./g,
   'If you need to step away from a job you booked, report it in the app so the request can go back on the marketplace for another independent driver to book.'],
  [/follow the assigned route shown in the app/g, 'follow the route shown in the app'],
  [/At the end of your shift, remember to unplug it and take the dashcam with you for your next Gig\./g,
   'When you finish the trip, unplug the dashcam and take it with you for the next job you book.'],
  [/making your net earnings much higher than rideshare or delivery gigs\./g, 'so you have no car expenses.'],
  [/How do I become a 101 Drivers driver\?/g, 'How do I join as an independent driver?'],
  [/Sign up on our driver registration page\. You'll need to verify your email, provide your details, and get approved by our team before you can start accepting deliveries\./g,
   'Sign up on the driver registration page, complete vetting, and then you can browse requests and book the ones you want.'],
  [/accept a gig/g, 'book a job'],
  [/choose their own schedule and gigs/g, 'choose their own schedule and jobs'],
  [/another nearby gig heading back/g, 'another nearby job heading back'],
  [/info@101drivers\.com/g, 'support@101drivers.com'],
  [/(^|[^\w$])gigs\b/g, '$1jobs'],
  [/(^|[^\w$])Gig\b/g, '$1Job'],
  [/(^|[^\w$])gig\b/g, '$1job'],
]

function applyAb5Wording(text: string): string {
  let t = text
  for (const [re, to] of AB5_FAQ_REWRITES) t = t.replace(re, to)
  return t
}

// Referral FAQ (referral email R2/R3) — added to BOTH help pages and to
// the FAQPage JSON-LD below, with the exact approved wording. If the CMS
// row already contains a referral FAQ, the DB version wins (sanitized).
const REFERRAL_FAQ = {
  question: 'How does the referral program work?',
  answer:
    'Referral rewards are paid to the person who shared the code: $10 when a business customer you refer completes their first paid delivery, up to $300 per rolling 30 days (business referrals only); $5 when a personal customer you refer completes their first paid delivery; $50 when an independent driver you refer signs up and completes their 5th booked job. See the Referral Program Terms.',
  linkHref: 'https://101drivers.com/referral-terms',
  linkLabel: 'Referral Program Terms',
}

function FaqItem({
  question,
  answer,
  linkHref,
  linkLabel,
}: {
  question: string
  answer: string
  linkHref?: string
  linkLabel?: string
}) {
  return (
    <div className="border-b border-slate-100 dark:border-slate-800 last:border-0">
      <button className="w-full text-left py-4 group">
        <div className="flex items-start justify-between gap-4">
          <span className="text-sm font-bold text-slate-900 dark:text-white group-hover:text-lime-600 dark:group-hover:text-lime-400 transition-colors">
            {question}
          </span>
          <HelpCircle className="h-4 w-4 text-slate-400 mt-0.5 shrink-0" />
        </div>
      </button>
      <p className="text-sm text-slate-600 dark:text-slate-400 pb-1 leading-relaxed">
        {answer}
      </p>
      {linkHref && linkLabel && (
        <a
          href={linkHref}
          className="inline-block pb-4 text-sm font-bold text-lime-600 dark:text-lime-400 hover:underline"
        >
          {linkLabel}
        </a>
      )}
    </div>
  )
}

export default function HelpPage({ type }: { type?: 'customer' | 'driver' }) {
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [])

  const isCustomer = type === 'customer'
  const isDriver = type === 'driver'

  // Fetch editable FAQs from API — fall back to hardcoded if not set
  const [dbFaqs, setDbFaqs] = useState<Array<{ question: string; answer: string }> | null>(null)

  useEffect(() => {
    const contentKey = isDriver ? 'help-driver' : 'help-customer'
    fetch(`${import.meta.env.VITE_API_URL}/api/content/${contentKey}`)
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (data?.content && Array.isArray(data.content) && data.content.length > 0) setDbFaqs(data.content) })
      .catch(() => {})
  }, [isDriver])

  // Use DB FAQs if available, otherwise fall back to hardcoded — then run
  // the AB5 wording guard over whatever is used, and make sure the
  // referral FAQ is present on both pages (referral email R2/R3).
  const baseFaqs = (isDriver ? (dbFaqs ?? driverFaqs) : isCustomer ? (dbFaqs ?? customerFaqs) : [])
    .map((f) => ({ ...f, question: applyAb5Wording(f.question), answer: applyAb5Wording(f.answer) }))
  const faqsWithReferral = baseFaqs.some((f) => /referral program/i.test(f.question))
    ? baseFaqs
    : [...baseFaqs, REFERRAL_FAQ]
  const activeDriverFaqs = isDriver ? faqsWithReferral : []
  const activeCustomerFaqs = isCustomer ? faqsWithReferral : []

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950">
      <SEOHead
        title={
          isDriver
            ? 'Driver Help & FAQs | 101 Drivers'
            : 'Customer Help & FAQs | 101 Drivers'
        }
        description={
          isDriver
            ? 'Answers for independent drivers about browsing requests, booking jobs, weekly payouts, checklists, and vehicle requirements on 101 Drivers.'
            : 'Answers about posting a vehicle pickup request, tracking its status, pricing, and insurance on 101 Drivers.'
        }
        canonicalUrl={
          isDriver
            ? 'https://101drivers.com/help-driver'
            : 'https://101drivers.com/help-customer'
        }
      />
      {/* Nav bar */}
      <nav
        className="sticky top-0 z-50 bg-white/80 dark:bg-slate-900/80 backdrop-blur-md border-b border-slate-200 dark:border-slate-800"
        style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
      >
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
          <Link
            to="/"
            className="flex items-center gap-2 text-slate-900 dark:text-white font-black text-lg hover:text-lime-500 transition-colors"
          >
            <Truck className="h-5 w-5" />
            101 Drivers
          </Link>
          <div className="flex items-center gap-3">
            <Link to="/">
              <Button variant="ghost" size="sm" className="text-slate-600 dark:text-slate-400">
                <ArrowLeft className="h-4 w-4 mr-1" />
                Home
              </Button>
            </Link>
          </div>
        </div>
      </nav>

      <main className="max-w-6xl mx-auto px-6 py-10 lg:py-16">
        {/* ── SEO: FAQPage structured data (JSON-LD) ──
            Eligible for FAQ rich results in Google Search — shows the
            Q/A pairs as expandable accordions directly in the SERP.
            Built from the SAME FAQ arrays rendered on the page, so the
            structured data always matches the visible content. */}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@type": "FAQPage",
              mainEntity: [
                ...(isCustomer ? activeCustomerFaqs : []),
                ...(isDriver ? activeDriverFaqs : []),
              ].map((faq) => ({
                "@type": "Question",
                name: faq.question,
                acceptedAnswer: {
                  "@type": "Answer",
                  text: faq.answer,
                },
              })),
            }),
          }}
        />
        {/* Header */}
        <div className="mb-10">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-12 h-12 rounded-2xl bg-lime-100 dark:bg-lime-900/20 flex items-center justify-center">
              <BookOpen className="h-6 w-6 text-lime-600 dark:text-lime-400" />
            </div>
            <div>
              <h1 className="text-3xl lg:text-4xl font-black text-slate-900 dark:text-white">
                Help Center
              </h1>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                Find answers to common questions
              </p>
            </div>
          </div>
        </div>

        {/* Tab switcher — hidden on the driver help page so drivers don't see
            a way to navigate to customer help. Only shown on the customer help
            page (and when type is undefined, e.g. a generic landing). */}
        <div className="flex gap-2 mb-8">
          <Link
            to="/help-customer"
            className={`px-5 py-3 rounded-2xl text-sm font-bold transition-all ${
              isCustomer
                ? 'bg-lime-500 text-slate-950 shadow-lg shadow-lime-500/20'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-800 hover:border-lime-300'
            }`}
          >
            <User className="h-4 w-4 inline mr-2" />
            Customer Help
          </Link>
            {isDriver ?  (<Link
            to="/help-driver"
            className={`px-5 py-3 rounded-2xl text-sm font-bold transition-all ${
              isDriver
                ? 'bg-lime-500 text-slate-950 shadow-lg shadow-lime-500/20'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-800 hover:border-lime-300'
            }`}
          >
            <Truck className="h-4 w-4 inline mr-2" />
            Driver Help
          </Link>): null}
        </div>
        

        {/* Content */}
        {isCustomer && (
          <div className="space-y-8">
            {/* Customer FAQ */}
            <Card className="border-slate-200 dark:border-slate-800 shadow-lg">
              <CardHeader>
                <CardTitle className="text-xl font-black flex items-center gap-2">
                  <HelpCircle className="h-5 w-5 text-lime-500" />
                  Frequently Asked Questions
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="divide-y-0">
                  {activeCustomerFaqs.map((faq, i) => (
                    <FaqItem
                      key={i}
                      question={faq.question}
                      answer={faq.answer}
                      linkHref={(faq as { linkHref?: string }).linkHref}
                      linkLabel={(faq as { linkLabel?: string }).linkLabel}
                    />
                  ))}
                </div>
              </CardContent>
            </Card>

            {/* Customer quick actions */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <Card className="border-slate-200 dark:border-slate-800">
                <CardContent className="p-5 text-center">
                  <div className="w-10 h-10 rounded-xl bg-lime-100 dark:bg-lime-900/20 flex items-center justify-center mx-auto mb-3">
                    <MapPin className="h-5 w-5 text-lime-600 dark:text-lime-400" />
                  </div>
                  <h3 className="font-bold text-sm text-slate-900 dark:text-white mb-1">Get a Quote</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
                    Calculate delivery cost instantly
                  </p>
                  <Link to="/">
                    <Button size="sm" className="w-full bg-lime-500 hover:bg-lime-600 text-slate-950 text-xs font-bold rounded-xl">
                      Get Started
                    </Button>
                  </Link>
                </CardContent>
              </Card>
              <Card className="border-slate-200 dark:border-slate-800">
                <CardContent className="p-5 text-center">
                  <div className="w-10 h-10 rounded-xl bg-lime-100 dark:bg-lime-900/20 flex items-center justify-center mx-auto mb-3">
                    <Users className="h-5 w-5 text-lime-600 dark:text-lime-400" />
                  </div>
                  <h3 className="font-bold text-sm text-slate-900 dark:text-white mb-1">Dealer Sign Up</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
                    Business account with unlimited quotes
                  </p>
                  <Link to="/auth/dealer-signin" search={{ mode: 'signup' }}>
                    <Button size="sm" className="w-full bg-lime-500 hover:bg-lime-600 text-slate-950 text-xs font-bold rounded-xl">
                      Sign Up
                    </Button>
                  </Link>
                </CardContent>
              </Card>
              <Card className="border-slate-200 dark:border-slate-800">
                <CardContent className="p-5 text-center">
                  <div className="w-10 h-10 rounded-xl bg-lime-100 dark:bg-lime-900/20 flex items-center justify-center mx-auto mb-3">
                    <MessageSquare className="h-5 w-5 text-lime-600 dark:text-lime-400" />
                  </div>
                  <h3 className="font-bold text-sm text-slate-900 dark:text-white mb-1">Contact Support</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
                    Need help? Reach out to our team
                  </p>
                  <div className="space-y-2">
                    <WhatsAppSupportButton
                      size="sm"
                      label="WhatsApp Us — Fastest"
                      className="w-full [&>button]:w-full"
                      buttonClassName="text-xs"
                    />
                    <a href="mailto:support@101drivers.com?subject=Customer Support Request" className="block">
                      <Button size="sm" variant="outline" className="w-full text-xs font-bold rounded-xl">
                        <Mail className="h-3 w-3 mr-1" />
                        Email Us
                      </Button>
                    </a>
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>
        )}

        {isDriver && (
          <div className="space-y-8">
            {/* Driver FAQ */}
            <Card className="border-slate-200 dark:border-slate-800 shadow-lg">
              <CardHeader>
                <CardTitle className="text-xl font-black flex items-center gap-2">
                  <HelpCircle className="h-5 w-5 text-lime-500" />
                  Frequently Asked Questions
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="divide-y-0">
                  {activeDriverFaqs.map((faq, i) => (
                    <FaqItem
                      key={i}
                      question={faq.question}
                      answer={faq.answer}
                      linkHref={(faq as { linkHref?: string }).linkHref}
                      linkLabel={(faq as { linkLabel?: string }).linkLabel}
                    />
                  ))}
                </div>
              </CardContent>
            </Card>

            {/* Driver quick actions */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <Card className="border-slate-200 dark:border-slate-800">
                <CardContent className="p-5 text-center">
                  <div className="w-10 h-10 rounded-xl bg-lime-100 dark:bg-lime-900/20 flex items-center justify-center mx-auto mb-3">
                    <Star className="h-5 w-5 text-lime-600 dark:text-lime-400" />
                  </div>
                  <h3 className="font-bold text-sm text-slate-900 dark:text-white mb-1">Become a Driver</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
                    Sign up and start earning
                  </p>
                  <Link to="/driver-onboarding">
                    <Button size="sm" className="w-full bg-lime-500 hover:bg-lime-600 text-slate-950 text-xs font-bold rounded-xl">
                      Apply Now
                    </Button>
                  </Link>
                </CardContent>
              </Card>
              <Card className="border-slate-200 dark:border-slate-800">
                <CardContent className="p-5 text-center">
                  <div className="w-10 h-10 rounded-xl bg-lime-100 dark:bg-lime-900/20 flex items-center justify-center mx-auto mb-3">
                    <Settings className="h-5 w-5 text-lime-600 dark:text-lime-400" />
                  </div>
                  <h3 className="font-bold text-sm text-slate-900 dark:text-white mb-1">Driver Preferences</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
                    Set your preferred areas and radius
                  </p>
                  <Link to="/driver-signin">
                    <Button size="sm" className="w-full bg-lime-500 hover:bg-lime-600 text-slate-950 text-xs font-bold rounded-xl">
                      Sign In
                    </Button>
                  </Link>
                </CardContent>
              </Card>
              <Card className="border-slate-200 dark:border-slate-800">
                <CardContent className="p-5 text-center">
                  <div className="w-10 h-10 rounded-xl bg-lime-100 dark:bg-lime-900/20 flex items-center justify-center mx-auto mb-3">
                    <MessageSquare className="h-5 w-5 text-lime-600 dark:text-lime-400" />
                  </div>
                  <h3 className="font-bold text-sm text-slate-900 dark:text-white mb-1">Report an Issue</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
                    Urgent? WhatsApp us. Otherwise, email
                  </p>
                  <div className="space-y-2">
                    <WhatsAppSupportButton
                      size="sm"
                      label="WhatsApp Us — Fastest"
                      className="w-full [&>button]:w-full"
                      buttonClassName="text-xs"
                    />
                    <a href="mailto:support@101drivers.com?subject=Driver Support Request" className="block">
                      <Button size="sm" variant="outline" className="w-full text-xs font-bold rounded-xl">
                        <Mail className="h-3 w-3 mr-1" />
                        Email Us
                      </Button>
                    </a>
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>
        )}

        {/* Contact section */}
        <div className="mt-12 pt-8 border-t border-slate-200 dark:border-slate-800">
          <Card className="border-slate-200 dark:border-slate-800 bg-gradient-to-br from-lime-50 to-white dark:from-lime-950/20 dark:to-slate-900">
            <CardContent className="p-8 text-center">
              <h2 className="text-2xl font-black text-slate-900 dark:text-white mb-2">
                Still need help?
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-400 mb-2 max-w-md mx-auto">
                If your issue is <span className="font-extrabold text-slate-900 dark:text-white">urgent</span>, the fastest way to reach us is WhatsApp — write to us there and our operations team will reply directly, usually within minutes.
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mb-6 max-w-md mx-auto">
                For non-urgent questions, email or call us and we'll get back to you the same business day.
              </p>
              <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
                <WhatsAppSupportButton
                  label="Chat on WhatsApp"
                  className="w-full sm:w-auto [&>button]:w-full"
                  buttonClassName="px-6"
                />
                <a href="mailto:support@101drivers.com?subject=Support Request from Help Center">
                  <Button className="bg-lime-500 hover:bg-lime-600 text-slate-950 font-bold rounded-xl px-6">
                    <Mail className="h-4 w-4 mr-2" />
                    Email Support
                  </Button>
                </a>
                <a href="tel:+13109628402">
                  <Button variant="outline" className="font-bold rounded-xl px-6">
                    <Phone className="h-4 w-4 mr-2" />
                    Call Us
                  </Button>
                </a>
              </div>
            </CardContent>
          </Card>
        </div>
      </main>

      {/* Footer — shared public footer */}
      <SiteFooter />
    </div>
  )
}
