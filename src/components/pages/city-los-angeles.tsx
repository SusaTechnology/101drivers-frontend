/**
 * City page — Los Angeles (/cities/los-angeles).
 *
 * Rebuilt from the hand-placed static page that used to live only on the
 * hosting (AB5 wording list, item 13): marketplace wording everywhere,
 * the standard pricing sentence (no per-mile dollar figure), no
 * "assigned"/"we deliver" language, and NO nearby-cities links (item 32 —
 * those city pages don't exist; if they are published later they must use
 * this page's wording).
 */
import { Link } from '@tanstack/react-router'
import {
  ArrowRight, Building2, Car, CheckCircle2, Clock, MapPin,
  Navigation, ShieldCheck, Camera, UserCheck,
} from 'lucide-react'
import { NavBar } from '../shared/layout/navbar'
import { SiteFooter } from '../shared/SiteFooter'
import { SEOHead } from '../shared/SEOHead'

const PRICING_SENTENCE =
  'Flat $101 for the first 25 miles, or tiered per-mile pricing. Get an instant quote at 101drivers.com.'

const NEIGHBORHOODS = [
  'Santa Monica', 'Beverly Hills', 'Hollywood', 'Downtown LA', 'Culver City',
  'Venice', 'Marina del Rey', 'Playa Vista', 'Westwood', 'Burbank',
  'Glendale', 'Pasadena', 'Long Beach', 'Torrance', 'Sherman Oaks',
]

const FAQS = [
  {
    q: 'How much does a vehicle pickup cost in Los Angeles?',
    a: 'Flat $101 for the first 25 miles, or tiered per-mile pricing. Get an instant quote at 101drivers.com. Insurance is included.',
  },
  {
    q: 'Can I post a request to or from LAX or other airports?',
    a: 'Yes. You can post requests to and from LAX and other LA-area airports, including Burbank (BUR), Long Beach (LGB), and John Wayne Airport (SNA). An independent driver chooses to book the job.',
  },
  {
    q: 'How do I track my vehicle?',
    a: 'After an independent driver books the request, you receive a tracking link by email (SMS optional). You can follow the vehicle on a live map and see photo proof of pickup and drop-off.',
  },
  {
    q: 'Is my vehicle insured during transport?',
    a: 'Yes. Every request includes insurance coverage at no additional cost. The vehicle is covered from pickup to drop-off, with condition photos documented at every step.',
  },
  {
    q: 'Do you serve areas outside Los Angeles?',
    a: 'Requests can be posted across Southern California — both pickup and drop-off must be within California. If you don\u2019t see your neighborhood, independent drivers can book requests across LA County. Get an instant quote at 101drivers.com.',
  },
]

const schema = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'Service',
      name: 'Vehicle pickup request marketplace',
      serviceType: 'Online marketplace for independent drivers',
      areaServed: { '@type': 'City', name: 'Los Angeles' },
      provider: { '@id': 'https://101drivers.com/#business' },
      description: PRICING_SENTENCE,
      offers: {
        '@type': 'Offer',
        price: '101.00',
        priceCurrency: 'USD',
        description: PRICING_SENTENCE,
      },
    },
    {
      '@type': 'FAQPage',
      mainEntity: FAQS.map((f) => ({
        '@type': 'Question',
        name: f.q,
        acceptedAnswer: { '@type': 'Answer', text: f.a },
      })),
    },
  ],
}

export default function CityLosAngelesPage() {
  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950">
      <SEOHead
        title="Vehicle Pickup & Return in Los Angeles | 101 Drivers"
        description="101 Drivers is an online marketplace that connects businesses with vetted, insured independent drivers in Los Angeles. Flat $101 for the first 25 miles, or tiered per-mile pricing. Get an instant quote at 101drivers.com."
        canonicalUrl="https://101drivers.com/cities/los-angeles"
        schema={schema}
      />
      <NavBar />

      <main className="w-full max-w-[1024px] mx-auto px-6 lg:px-8 py-10 lg:py-14 space-y-10">
        {/* Hero */}
        <section className="max-w-3xl">
          <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-lime-500/10 border border-lime-500/25 w-fit mb-4">
            <MapPin className="w-4 h-4 text-lime-500" />
            <span className="text-[10px] font-extrabold uppercase tracking-widest text-slate-700 dark:text-slate-300">
              Los Angeles, California
            </span>
          </div>
          <h1 className="text-4xl sm:text-5xl font-black leading-[1.06] text-slate-900 dark:text-white">
            Vehicle Pickup &amp; Return in Los Angeles
          </h1>
          <p className="mt-5 text-base lg:text-lg text-slate-600 dark:text-slate-400 leading-relaxed">
            101 Drivers is an online marketplace that connects businesses with
            vetted, insured independent drivers in Los Angeles. Businesses post
            a request, and an independent driver chooses to book the job.
            {PRICING_SENTENCE.replace('Get an instant quote at 101drivers.com.', 'Get an instant quote right here.')}
          </p>
          <div className="mt-6 flex flex-col sm:flex-row gap-3">
            <Link
              to="/"
              className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-2xl bg-lime-500 text-slate-950 hover:bg-lime-600 hover:shadow-lg hover:shadow-lime-500/20 transition font-extrabold"
            >
              Get an Instant Quote
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              to="/help-customer"
              className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-2xl font-extrabold border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 hover:bg-slate-50 dark:hover:bg-slate-900 transition"
            >
              How it works
            </Link>
          </div>
          <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">
            New accounts pay in advance. Once your business is approved, the
            flat $101 can be billed after delivery.
          </p>
        </section>

        {/* How it works */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[
            {
              icon: Building2,
              title: '1. Post a request',
              text: 'Enter the pickup and drop-off addresses in Los Angeles, choose a time window, and get an instant quote.',
            },
            {
              icon: UserCheck,
              title: '2. An independent driver books the job',
              text: 'The independent driver who books your request arrives at your LA location, photographs the vehicle condition, and starts the trip.',
            },
            {
              icon: Navigation,
              title: '3. Track it live',
              text: 'Follow the vehicle on a live map and see photo proof of pickup and drop-off, with email updates at every step.',
            },
          ].map((s) => (
            <div key={s.title} className="rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
              <div className="w-10 h-10 rounded-2xl bg-lime-500/15 flex items-center justify-center mb-3">
                <s.icon className="h-5 w-5 text-lime-600 dark:text-lime-400" />
              </div>
              <h2 className="font-extrabold text-slate-900 dark:text-white">{s.title}</h2>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">{s.text}</p>
            </div>
          ))}
        </section>

        {/* Pricing */}
        <section className="rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8">
          <div className="flex items-start gap-4">
            <div className="w-11 h-11 rounded-2xl bg-lime-500/15 flex items-center justify-center shrink-0">
              <Car className="h-5 w-5 text-lime-600 dark:text-lime-400" />
            </div>
            <div>
              <h2 className="text-xl font-black text-slate-900 dark:text-white">
                Pricing in Los Angeles
              </h2>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                {PRICING_SENTENCE} Insurance is included on every request.
              </p>
              <ul className="mt-4 space-y-2 text-sm text-slate-600 dark:text-slate-300">
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="h-4 w-4 text-lime-500 mt-0.5 shrink-0" />
                  <span><span className="font-bold text-slate-900 dark:text-white">$101.00</span> covers the first 25 miles of each request.</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="h-4 w-4 text-lime-500 mt-0.5 shrink-0" />
                  <span>Longer requests use tiered per-mile pricing — the exact total is in your instant quote before you confirm.</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="h-4 w-4 text-lime-500 mt-0.5 shrink-0" />
                  <span>Insurance is included at no additional cost.</span>
                </li>
              </ul>
            </div>
          </div>
        </section>

        {/* Locations */}
        <section className="rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8">
          <h2 className="text-xl font-black text-slate-900 dark:text-white flex items-center gap-2">
            <MapPin className="h-5 w-5 text-lime-500" />
            Where requests can start or end
          </h2>
          <p className="mt-3 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            Requests can start or end at residential addresses, dealerships,
            auction houses, airports (LAX, BUR, LGB), and storage facilities.
            Neighborhoods across LA County are covered — from{' '}
            {NEIGHBORHOODS.slice(0, 8).join(', ')} and more.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            {NEIGHBORHOODS.map((n) => (
              <span
                key={n}
                className="px-3 py-1.5 rounded-full bg-slate-100 dark:bg-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-300"
              >
                {n}
              </span>
            ))}
          </div>
        </section>

        {/* FAQ */}
        <section className="rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8">
          <h2 className="text-xl font-black text-slate-900 dark:text-white mb-4">
            Los Angeles FAQ
          </h2>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {FAQS.map((f) => (
              <div key={f.q} className="py-4">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">{f.q}</h3>
                <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">{f.a}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Trust strip */}
        <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {[
            { icon: ShieldCheck, text: 'Insurance on every request' },
            { icon: Camera, text: 'Photo proof at pickup and drop-off' },
            { icon: Clock, text: 'Live tracking with email updates' },
          ].map((t) => (
            <div key={t.text} className="flex items-center gap-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <t.icon className="h-5 w-5 text-lime-500 shrink-0" />
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">{t.text}</p>
            </div>
          ))}
        </section>
      </main>

      <SiteFooter />
    </div>
  )
}
