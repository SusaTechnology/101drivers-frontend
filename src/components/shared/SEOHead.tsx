import { useEffect } from 'react'

export interface SEOHeadProps {
  title?: string
  description?: string
  canonicalUrl?: string
  ogType?: string
  ogImage?: string
  ogImageAlt?: string
  twitterCard?: 'summary' | 'summary_large_image'
  schema?: Record<string, unknown> | Array<Record<string, unknown>>
  noindex?: boolean
  /** Remove the canonical link instead of setting one (404 / 410 screens
      must not advertise a self-canonical for a URL that doesn't exist). */
  noCanonical?: boolean
}

const DEFAULT_TITLE = '101 Drivers — Online Marketplace for Vehicle Pickup & Return in California'
const DEFAULT_DESCRIPTION =
  '101 Drivers is an online marketplace that connects businesses with vetted, insured independent drivers. Businesses post a request, and an independent driver chooses to book the job. Instant quotes, live tracking, and insurance on every move.'
const DEFAULT_IMAGE = 'https://101drivers.com/og-image.png'
const DEFAULT_IMAGE_ALT = '101 Drivers — online marketplace for vehicle pickup and return in California'
const BASE_URL = 'https://101drivers.com'

function setOrCreateMeta(selector: string, attributeName: string, attributeValue: string, content: string) {
  let element = document.querySelector(selector) as HTMLMetaElement | null
  if (!element) {
    element = document.createElement('meta')
    element.setAttribute(attributeName, attributeValue)
    document.head.appendChild(element)
  }
  element.setAttribute('content', content)
}

function setOrCreateLink(rel: string, href: string) {
  let element = document.querySelector(`link[rel="${rel}"]`) as HTMLLinkElement | null
  if (!element) {
    element = document.createElement('link')
    element.rel = rel
    document.head.appendChild(element)
  }
  element.href = href
}

export function SEOHead({
  title = DEFAULT_TITLE,
  description = DEFAULT_DESCRIPTION,
  canonicalUrl,
  ogType = 'website',
  ogImage = DEFAULT_IMAGE,
  ogImageAlt = DEFAULT_IMAGE_ALT,
  twitterCard = 'summary_large_image',
  schema,
  noindex = false,
  noCanonical = false,
}: SEOHeadProps) {
  useEffect(() => {
    // 1. Update Title
    document.title = title

    // 2. Meta description & title
    setOrCreateMeta('meta[name="description"]', 'name', 'description', description)
    setOrCreateMeta('meta[name="title"]', 'name', 'title', title)

    // 3. Robots meta (if explicitly requested noindex)
    if (noindex) {
      setOrCreateMeta('meta[name="robots"]', 'name', 'robots', 'noindex, nofollow')
    }
    // Coordinate with the root-route robots effect (__root.tsx): that
    // effect runs on every pathname and would otherwise overwrite this
    // page's noindex (child effects run before the parent's). Keyed by
    // pathname so pages WITHOUT SEOHead fall back to the root effect's
    // own decision.
    if (typeof window !== 'undefined') {
      ;(window as unknown as { __SEO_NOINDEX__: { path: string; noindex: boolean } }).__SEO_NOINDEX__ =
        { path: window.location.pathname, noindex }
    }

    // 4. Canonical URL — removed entirely on not-found / gone screens so a
    //    dead URL never advertises a self-referencing canonical.
    const canonical =
      canonicalUrl ||
      (typeof window !== 'undefined'
        ? `${BASE_URL}${window.location.pathname === '/home' ? '/' : window.location.pathname}`
        : BASE_URL)
    const canonicalEl = document.querySelector('link[rel="canonical"]') as HTMLLinkElement | null
    if (noCanonical) {
      canonicalEl?.remove()
    } else {
      setOrCreateLink('canonical', canonical)
    }

    // 5. Open Graph
    setOrCreateMeta('meta[property="og:title"]', 'property', 'og:title', title)
    setOrCreateMeta('meta[property="og:description"]', 'property', 'og:description', description)
    setOrCreateMeta('meta[property="og:type"]', 'property', 'og:type', ogType)
    if (!noCanonical) {
      setOrCreateMeta('meta[property="og:url"]', 'property', 'og:url', canonical)
    }
    setOrCreateMeta('meta[property="og:image"]', 'property', 'og:image', ogImage)
    setOrCreateMeta('meta[property="og:image:alt"]', 'property', 'og:image:alt', ogImageAlt)
    setOrCreateMeta('meta[property="og:site_name"]', 'property', 'og:site_name', '101 Drivers')

    // 6. Twitter Cards
    setOrCreateMeta('meta[name="twitter:card"]', 'name', 'twitter:card', twitterCard)
    setOrCreateMeta('meta[name="twitter:title"]', 'name', 'twitter:title', title)
    setOrCreateMeta('meta[name="twitter:description"]', 'name', 'twitter:description', description)
    setOrCreateMeta('meta[name="twitter:image"]', 'name', 'twitter:image', ogImage)

    // 7. Schema.org JSON-LD (dynamic injection)
    const scriptId = 'seo-dynamic-json-ld'
    let scriptEl = document.getElementById(scriptId) as HTMLScriptElement | null

    if (schema) {
      if (!scriptEl) {
        scriptEl = document.createElement('script')
        scriptEl.id = scriptId
        scriptEl.type = 'application/ld+json'
        document.head.appendChild(scriptEl)
      }
      scriptEl.textContent = JSON.stringify(schema)
    } else if (scriptEl) {
      scriptEl.remove()
    }
  }, [title, description, canonicalUrl, ogType, ogImage, ogImageAlt, twitterCard, schema, noindex, noCanonical])

  return null
}
