//@ts-nocheck
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  ArrowRight,
  Menu,
  X,
  Verified,
  Mail,
  Bolt,
  Target,
  Flag,
  Ruler,
  Map,
  Navigation,
  Phone,
  Store,
  User,
  ShipWheel,
  LogIn,
  Home,
  Shield,
  Camera,
  Gauge,
  FileText,
  CheckCircle,
  AlertTriangle,
  Settings,
  QrCode,
  Truck,
  Package,
  Users,
  Award,
  Lock,
  Info,
  ChevronRight,
  MapPinned,
  Car,
  Building,
  Briefcase,
  KeyRound,
  CreditCard,
  Sparkles,
  UserCircle,
  Download,
  Send,
  Loader2,
  Check,
  ClipboardCheck,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  ACTIVATE_QUOTE_EVENT,
  SELECT_SIGNUP_CARD_EVENT,
  type SignupCard,
} from "@/hooks/useRequestDelivery";
import { NavBar } from "../shared/layout/navbar";
import { DealerSignupForm } from "../auth/DealerSignupForm";
import RouteMap from '@/components/map/RouteMap';
import LocationAutocomplete from "../map/LocationAutocomplete";
import { useJsApiLoader } from "@react-google-maps/api";
import { GOOGLE_MAPS_LIBRARIES, GOOGLE_MAPS_SCRIPT_ID } from '@/lib/google-maps-config';
import { useCreate, useDataQuery, isAuthenticated, getLastKnownRoles } from "@/lib/tanstack/dataQuery";
import { toast } from "sonner";
import { usePickupZones } from "@/hooks/usePickupZones";
import { isInPickupZone } from "@/lib/geo-utils";
import { getAdvertisedRateSummary } from "@/lib/pricing/home-quote";
import {
  coerceQuoteUsage,
  fetchGuestQuoteUsage,
  quoteCapMessage,
  type QuoteUsageSnapshot,
} from "@/lib/pricing/quote-usage";
import { WhatsAppIcon } from "@/components/shared/WhatsAppSupportButton";
import { SiteFooter } from "@/components/shared/SiteFooter";
import {
  usePublicSocialSettings,
  deriveSocialEntries,
} from "@/components/shared/SocialLinks";
import { usePublicDefaultPricing } from "@/hooks/pricing/usePublicDefaultPricing";
import { SEOHead } from "../shared/SEOHead";

// Types for landing page settings
interface LandingPageSettings {
  fundraisingEnabled: boolean;
  dealerLeadEnabled: boolean;
  investorLeadEnabled: boolean;
  investorDeckTitle: string | null;
  investorDeckUrl: string | null;
  dealerLeadCtaTitle: string | null;
  dealerLeadCtaDescription: string | null;
  investorLeadCtaTitle: string | null;
  investorLeadCtaDescription: string | null;
}

// Types for lead submissions
interface DealerLeadForm {
  businessName: string;
  contactName: string;
  phone: string;
  email: string;
  message: string;
}

interface InvestorLeadForm {
  name: string;
  email: string;
  message: string;
}

// ─── Landing-page quote memory (module scope) ──────────────────────
// Memory rule: remember the visitor's last delivery type + addresses so a
// returning visitor never has to retype them. The saved type also drives
// the "skip straight to the address fields" behavior after clicking
// "Request a Delivery".
const HOME_QUOTE_PREFILL_KEY = "homeQuotePrefill";
type HomeDeliveryType = "BUSINESS" | "PERSONAL";
function readHomeQuotePrefill(): {
  deliveryType?: HomeDeliveryType;
  pickupAddress?: string;
  dropoffAddress?: string;
} {
  try {
    const raw = localStorage.getItem(HOME_QUOTE_PREFILL_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export default function LandingPage() {
  const navigate = useNavigate();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const savedPrefill = readHomeQuotePrefill();
  const [pickupAddress, setPickupAddress] = useState(savedPrefill.pickupAddress ?? "");
  const [dropoffAddress, setDropoffAddress] = useState(savedPrefill.dropoffAddress ?? "");
  const [pickupCoords, setPickupCoords] = useState<google.maps.LatLngLiteral | null>(null);
  const [dropoffCoords, setDropoffCoords] = useState<google.maps.LatLngLiteral | null>(null);
  const [distance, setDistance] = useState<number | null>(null);
  const [quoteResult, setQuoteResult] = useState<any>(null);
  const [isLoadingQuote, setIsLoadingQuote] = useState(false);

  // ─── Selected signup card in the #dealers section ────────────────
  // The navbar's Business and Personal tabs BOTH land on #dealers now —
  // the clicked tab is expressed by coloring the matching card (dark bg +
  // lime ring + check). SHARED STATE: the #dealers cards and the hero
  // quote-form chooser are ONE choice — selecting Business/Personal in
  // either place selects it in both. The cards style off deliveryType
  // DIRECTLY: with nothing chosen yet BOTH cards render neutral (symmetric
  // — a visitor who clicks the navbar's Business tab sees the business
  // card light up, exactly like Personal; the old `?? "BUSINESS"` default
  // pre-styled business as selected, which made that click a visual
  // no-op). Clicking a card, the navbar tabs (event), or arriving via
  // #dealers-business / #dealers-personal all set the same state (see
  // setSignupCard below, an alias of handleDeliveryTypeChange).

  // ─── Guest daily quote budget (client mirror) ────────────────────
  // The SERVER owns the budget (per-IP daily counter, 429 once over);
  // this state is only a mirror so the quote button can tell the truth
  // BEFORE an attempt: budget left → "Instant Quote", gone → "Continue"
  // (opens the signup gate, never calculates). null = unknown / not
  // capped → normal behavior; the server stays the backstop either way.
  const [quoteUsage, setQuoteUsage] = useState<QuoteUsageSnapshot | null>(null);
  const quoteCapReached =
    !!quoteUsage && quoteUsage.remaining !== null && quoteUsage.remaining <= 0;
  const capToastShownRef = useRef(false);

  // ─── Delivery type (Business / Personal) ───────────────────────────
  // Requirement: the delivery-type question is the FIRST interactive
  // element on the page. New visitors start with NOTHING selected — the
  // From/To address fields stay disabled until they pick a type, and
  // tapping a disabled field scrolls back to the chooser with a
  // highlight. Logged-in customers keep the saved/default choice. The choice
  // drives which pricing model the SERVER engine applies (BUSINESS → flat
  // PER_MILE, PERSONAL → A-B-C bands) and is remembered for next visits.
  // Logged-in customers skip the delivery-type question ("land on the map
  // with their saved type and real rate"). Drivers/admins still see it —
  // they are not delivery customers.
  const isLoggedInCustomer = (() => {
    if (!isAuthenticated()) return false;
    const roles = getLastKnownRoles();
    return !roles.includes("DRIVER") && !roles.includes("ADMIN");
  })();

  const [deliveryType, setDeliveryType] = useState<HomeDeliveryType | null>(
    isLoggedInCustomer ? (savedPrefill.deliveryType ?? "BUSINESS") : (savedPrefill.deliveryType ?? null)
  );

  // The #dealers cards read the SAME state as the hero chooser (see the
  // comment above). null → NEITHER card is pre-selected: two neutral
  // cards, and the first explicit choice (navbar tab, card click,
  // #dealers-* hash) lights its card. The QUOTE engine still defaults to
  // BUSINESS pricing when nothing is chosen (the serviceType mapping
  // keeps `deliveryType ?? "BUSINESS"`) — only the card styling changed,
  // so clicking Business is always a visible change.

  // ─── Live pricing config ───────────────────────────────────────────
  // Fetches the admin-configured default pricing config from the
  // PUBLIC endpoint (no auth required — landing-page visitors are not
  // logged in). Falls back to HOME_FLAT_QUOTE_CONFIG if the endpoint
  // returns null or fails, so the home page stays resilient.
  const { config: livePricingConfig } = usePublicDefaultPricing();
  // Summary of the advertised rate (used by the empty-state subtitle
  // and the JSON-LD structured data — pulls from LIVE values when
  // available, falls back to hard-coded values otherwise).
  const advertisedRate = getAdvertisedRateSummary(livePricingConfig);

  // Ref mirror of livePricingConfig — kept for the advertised-rate subtitle
  // and JSON-LD (SEO). The quote itself is computed SERVER-SIDE now, so the
  // config no longer participates in any pricing math here.
  const livePricingConfigRef = useRef(livePricingConfig);
  useEffect(() => {
    livePricingConfigRef.current = livePricingConfig;
  }, [livePricingConfig]);

  // Ref to the #estimate section so the "Instant Quote" button can
  // smooth-scroll to it after computing the price.
  const estimateRef = useRef<HTMLElement | null>(null);

  // Signature of the last quoted input combination
  // (deliveryType || pickupAddress || dropoffAddress). Guarantees each
  // exact route+type combination is quoted exactly ONCE: without it, the
  // auto-quote effect would re-fire whenever isLoadingQuote flipped back
  // to false or the callback identity changed — quoting identical inputs
  // in a loop and creating duplicate Quote rows server-side.
  const lastQuotedKeyRef = useRef<string | null>(null);

  // Bumped every time the route inputs change (address selected/cleared).
  // In-flight Google Directions callbacks compare against this counter
  // and discard their result if the user moved on to a different route
  // mid-request — otherwise a slow stale response could repopulate
  // `distance` for the OLD route and trigger a quote for the wrong miles.
  const routeVersionRef = useRef(0);

  // Error states for validation
  const [pickupError, setPickupError] = useState("");
  const [dropoffError, setDropoffError] = useState("");

  // Pickup zone check state (null = not checked yet)
  const [pickupInZone, setPickupInZone] = useState<boolean | null>(null);

  // ─── "Choose a delivery type first" guidance ────────────────────────
  // While no delivery type is selected the From/To fields are disabled.
  // When the visitor taps a disabled field anyway (invisible overlay
  // buttons on each field), we scroll the type chooser (#quote) into view
  // and highlight it — lime ring + shadow + pulsing wash — until they
  // pick a type. The highlight clears as soon as a choice is made.
  const [typeHighlight, setTypeHighlight] = useState(false);
  const promptDeliveryType = useCallback(() => {
    document.getElementById("quote")?.scrollIntoView({ behavior: "smooth", block: "center" });
    setTypeHighlight(true);
  }, []);

  // Lead form states
  const [dealerLeadForm, setDealerLeadForm] = useState<DealerLeadForm>({
    businessName: '',
    contactName: '',
    phone: '',
    email: '',
    message: '',
  });
  const [dealerPhoneDisplay, setDealerPhoneDisplay] = useState('');

  // Format phone to (555) 555-5555
  const formatPhoneNumber = (value: string): string => {
    const digits = value.replace(/\D/g, '').slice(0, 10);
    if (digits.length === 0) return '';
    if (digits.length <= 3) return digits;
    if (digits.length <= 6) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
    return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  };

  const handleDealerPhoneChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    // Strip everything except digits immediately
    const raw = e.target.value.replace(/\D/g, '').slice(0, 10);
    setDealerLeadForm({ ...dealerLeadForm, phone: raw });
    setDealerPhoneDisplay(formatPhoneNumber(raw));
  };
  const [investorLeadForm, setInvestorLeadForm] = useState<InvestorLeadForm>({
    name: '',
    email: '',
    message: '',
  });
  const [dealerLeadSuccess, setDealerLeadSuccess] = useState(false);
  const [investorLeadSuccess, setInvestorLeadSuccess] = useState(false);

  // Fetch pickup zones (public endpoint)
  const { zones } = usePickupZones();

  // Social profile links for the JSON-LD sameAs below — same public
  // settings endpoint the footer icons use (shared React Query cache, so
  // this adds no extra request). WhatsApp is a chat link, not a profile
  // page, so it is excluded per Google's social-profile guidelines.
  const { data: socialSettings } = usePublicSocialSettings();
  const sameAsProfiles = deriveSocialEntries(socialSettings, {
    includeWhatsApp: false,
  }).map((entry) => entry.href);

  // Fetch landing page settings (public endpoint, no auth)
  const { data: settings, isLoading: settingsLoading, isError: settingsError, error: settingsErrorMsg } = useDataQuery<LandingPageSettings>({
    apiEndPoint: `${import.meta.env.VITE_API_URL}/api/appSettings/public/landing-page`,
    noFilter: true,
    fetchWithoutRefresh: true,
    publicEndpoint: true, // Skip token refresh on 401 - this is a public endpoint
  });

  // Debug: log settings
  useEffect(() => {
    console.log('Landing page settings:', settings);
    if (settingsError) {
      console.error('Settings fetch error:', settingsErrorMsg);
    }
  }, [settings, settingsError, settingsErrorMsg]);

  const { isLoaded } = useJsApiLoader({
    id: GOOGLE_MAPS_SCRIPT_ID,
    googleMapsApiKey: import.meta.env.VITE_GOOGLE_MAPS_API_KEY,
    libraries: GOOGLE_MAPS_LIBRARIES, 
  });

  // NOTE: The home page no longer calls the backend quote-preview endpoint
  // (the legacy `getQuote` mutation was removed — it was never invoked and
  // only existed for reference). The price is computed client-side via
  // `calculateHomeQuote` (see src/lib/pricing/home-quote.ts), which
  // delegates the math to the shared `calculatePricing` util and uses the
  // LIVE admin-configured default pricing config fetched by
  // `usePublicDefaultPricing`. If the live config is unavailable (network
  // error, no config in DB), the adapter falls back to the hard-coded
  // `HOME_FLAT_QUOTE_CONFIG` advertised rate. The price actually charged
  // for a booked delivery is always recomputed server-side by the backend
  // pricing engine — the home-page number is an instant estimate only.

  const handlePickupSelect = useCallback((place: google.maps.places.PlaceResult) => {
    setPickupError("");
    setPickupInZone(null);
    if (place.geometry?.location) {
      const lat = place.geometry.location.lat();
      const lng = place.geometry.location.lng();
      const address = place.formatted_address || '';

      // Immediately check if pickup is inside a service zone
      if (zones.length > 0) {
        const { inZone } = isInPickupZone(lat, lng, zones);
        if (!inZone) {
          // Reject out-of-zone pickup immediately
          setPickupAddress("");
          setPickupCoords(null);
          setPickupInZone(false);
          setPickupError("This address is outside our Westside pickup zone.");
          setDropoffAddress("");
          setDropoffCoords(null);
          setQuoteResult(null);
          setDistance(null);
          lastQuotedKeyRef.current = null;
          routeVersionRef.current += 1;
          toast.error("Outside service area", {
            description: "Pickup must be inside our LA-area pickup zone. See the green area on the map.",
          });
          return;
        }
      }

      setPickupCoords({ lat, lng });
      setPickupAddress(address);
      setPickupInZone(true);
      // Invalidate the previous quote so the auto-quote effect re-quotes
      // the CURRENT addresses only (server-side pricing).
      setDistance(null);
      setQuoteResult(null);
      lastQuotedKeyRef.current = null;
      routeVersionRef.current += 1;
      console.log('Pickup address set:', address, 'Coords:', { lat, lng });
    }
  }, [zones]);

  const handleDropoffSelect = useCallback((place: google.maps.places.PlaceResult) => {
    setDropoffError("");
    if (place.geometry?.location) {
      const lat = place.geometry.location.lat();
      const lng = place.geometry.location.lng();
      setDropoffCoords({ lat, lng });
      const address = place.formatted_address || '';
      setDropoffAddress(address);
      // Invalidate the previous quote so the auto-quote effect re-quotes
      // the CURRENT addresses only (server-side pricing).
      setDistance(null);
      setQuoteResult(null);
      lastQuotedKeyRef.current = null;
      routeVersionRef.current += 1;
      console.log('Dropoff address set:', address, 'Coords:', { lat, lng });
    }
  }, []);

  // Handle clearing pickup address
  const handlePickupClear = useCallback(() => {
    setPickupAddress("");
    setPickupCoords(null);
    setPickupError("");
    setDistance(null);
    setQuoteResult(null);
    setPickupInZone(null);
    lastQuotedKeyRef.current = null;
    routeVersionRef.current += 1;
  }, []);

  // Handle clearing dropoff address
  const handleDropoffClear = useCallback(() => {
    setDropoffAddress("");
    setDropoffCoords(null);
    setDropoffError("");
    setDistance(null);
    setQuoteResult(null);
    setPickupInZone(null);
    lastQuotedKeyRef.current = null;
    routeVersionRef.current += 1;
  }, []);

  // Double-check zone after quote result (server-side validation)
  useEffect(() => {
    if (quoteResult && pickupCoords && zones.length > 0) {
      const { inZone } = isInPickupZone(pickupCoords.lat, pickupCoords.lng, zones);
      setPickupInZone(inZone);
    }
  }, [quoteResult, pickupCoords, zones]);

  // ─── Cap-mirror updates (guest only) ──────────────────────────────
  // Single funnel for every place the server reports budget usage: the
  // first-paint peek, a successful quote response, or a 429 body. The
  // cap toast fires ONCE when the budget first reads exhausted — the
  // moment the visitor has spent today's free quotes.
  const applyQuoteUsage = useCallback(
    (raw: unknown, opts?: { exhausted?: boolean; message?: string }) => {
      if (isAuthenticated()) return; // accounts have their own budgets — the guest gate never applies
      const snapshot = coerceQuoteUsage(raw, opts);
      if (!snapshot) return;
      setQuoteUsage(snapshot);
      const exhausted = snapshot.remaining !== null && snapshot.remaining <= 0;
      if (exhausted && !capToastShownRef.current) {
        capToastShownRef.current = true;
        toast.error("Daily quote limit reached", {
          description: opts?.message ?? quoteCapMessage(snapshot.limit),
          duration: 8000,
        });
      }
    },
    []
  );

  // Compute the REAL price on the server — the same pricing engine that
  // prices the eventual delivery. One source of truth: the landing price
  // and the charged price can no longer diverge. The delivery type drives
  // the pricing model (BUSINESS → flat PER_MILE, PERSONAL → A-B-C bands);
  // the server also validates the addresses and computes the route.
  const handleCalculateEstimate = useCallback(async (opts?: { scrollToEstimate?: boolean }) => {
    const scrollToEstimate = opts?.scrollToEstimate ?? false;

    // No delivery type chosen → the address fields are disabled, so this
    // can only happen via a stale CTA. Point the user back to the chooser.
    if (!deliveryType) {
      promptDeliveryType();
      return;
    }

    if (!pickupAddress || !dropoffAddress) {
      if (!pickupAddress) setPickupError("From address is required");
      if (!dropoffAddress) setDropoffError("To address is required");
      return;
    }
    // Block if pickup is already confirmed out of zone
    if (pickupInZone === false) {
      setPickupError("This address is outside our Westside pickup zone.");
      return;
    }
    // Clear any previous errors
    setPickupError("");
    setDropoffError("");
    setIsLoadingQuote(true);

    try {
      const versionAtStart = routeVersionRef.current;
      const response = await fetch(
        `${import.meta.env.VITE_API_URL}/api/deliveryRequests/individual/quote-preview`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            pickupAddress,
            dropoffAddress,
            serviceType: deliveryType === "BUSINESS" ? "BETWEEN_LOCATIONS" : "HOME_DELIVERY",
            deliveryType,
          }),
        }
      );
      // The user changed the route (or type) while this request was in
      // flight — discard the stale result instead of showing a price for
      // a route they already left behind.
      if (routeVersionRef.current !== versionAtStart) return;

      if (!response.ok) {
        let body: unknown = null;
        let message = "Could not calculate the price right now. Please try again in a moment.";
        try {
          body = await response.json();
          const parsed = body as { message?: unknown } | null;
          if (parsed?.message) {
            message = Array.isArray(parsed.message) ? parsed.message.join(", ") : String(parsed.message);
          }
        } catch { /* non-JSON error body — keep the default message */ }
        setQuoteResult(null);
        if (response.status === 429) {
          // Server truth: today's guest budget is gone. Mirror it (the
          // button flips to "Continue" from now on) and deliver the
          // dev-spec cap message. The server already refused the 4th
          // calculation — nothing was priced, nothing was charged.
          applyQuoteUsage(body, { exhausted: true, message });
          return;
        }
        toast.error("Price unavailable", { description: message });
        return;
      }

      const quote = await response.json();
      setQuoteResult(quote);
      setDistance(quote?.distanceMiles != null ? Math.round(quote.distanceMiles) : null);

      // Mirror the post-quote budget — flips the button to "Continue"
      // (with the one-time cap toast) the moment today's free quota is
      // exhausted, so the very next click can't promise a calculation.
      applyQuoteUsage(quote?.quoteUsage);

      // Mark this exact type+route as quoted so the auto-fire effect
      // doesn't re-quote the same combination right after a manual click.
      lastQuotedKeyRef.current = `${deliveryType}||${pickupAddress}||${dropoffAddress}`;

      // Memory rule — remember what the visitor entered (type + addresses)
      // so a returning visitor never has to retype. Also enables the
      // "skip straight to the address fields" behavior for saved types.
      try {
        localStorage.setItem(
          HOME_QUOTE_PREFILL_KEY,
          JSON.stringify({ deliveryType, pickupAddress, dropoffAddress })
        );
      } catch { /* storage unavailable (private mode) — memory rule just won't persist */ }

      // Smooth-scroll to the Service Price section so the user sees the
      // price. Slight delay so the quote result is painted first.
      if (scrollToEstimate) {
        setTimeout(() => {
          estimateRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 50);
      }
    } finally {
      setIsLoadingQuote(false);
    }
  }, [pickupAddress, dropoffAddress, pickupInZone, deliveryType, promptDeliveryType, applyQuoteUsage]);

  // Auto-fire the server quote as soon as both addresses are selected and
  // pickup is confirmed inside the zone. The server computes the driving
  // distance AND the price in one call, so no client-side Directions
  // pre-pass is needed anymore. The lastQuotedKeyRef signature guard keeps
  // this at exactly ONE request per (type, pickup, dropoff) combination.
  // Note: this auto-fire does NOT scroll — only the button click scrolls,
  // so the page doesn't jump around while the user is still typing.
  // Once the guest budget is gone the auto-fire stays quiet: the server
  // would only answer 429 again, and the button already says "Continue".
  useEffect(() => {
    if (deliveryType && pickupAddress && dropoffAddress && pickupCoords && dropoffCoords && pickupInZone === true && !isLoadingQuote && !quoteCapReached) {
      const signature = `${deliveryType}||${pickupAddress}||${dropoffAddress}`;
      if (lastQuotedKeyRef.current === signature) return;
      lastQuotedKeyRef.current = signature;
      handleCalculateEstimate({ scrollToEstimate: false });
    }
  }, [pickupAddress, dropoffAddress, pickupCoords, dropoffCoords, pickupInZone, deliveryType, isLoadingQuote, quoteCapReached, handleCalculateEstimate]);

  // Learn the guest's budget at FIRST PAINT so a visitor who already
  // used today's free quotes — same session, a refresh, a back
  // navigation, or a second tab (the counter is server-side per IP) —
  // sees "Continue" immediately instead of a button promising a
  // calculation it can't run. Logged-in visitors are exempt from the
  // guest gate entirely; failures fall back to normal labeling and the
  // server-side 429 stays the backstop.
  useEffect(() => {
    if (isAuthenticated()) return;
    let cancelled = false;
    fetchGuestQuoteUsage().then((snapshot) => {
      if (!cancelled && snapshot) setQuoteUsage(snapshot);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // ─── Delivery type switch ───────────────────────────────────────────
  // The map shows TWO different prices depending on the request type —
  // switching the type must drop the old quote so the fresh price for the
  // selected model (flat vs A-B-C) computes immediately.
  const handleDeliveryTypeChange = useCallback((type: HomeDeliveryType) => {
    if (type === deliveryType) return;
    setDeliveryType(type);
    setTypeHighlight(false);
    setQuoteResult(null);
    lastQuotedKeyRef.current = null;
    try {
      localStorage.setItem(
        HOME_QUOTE_PREFILL_KEY,
        JSON.stringify({ deliveryType: type, pickupAddress, dropoffAddress })
      );
    } catch { /* storage unavailable */ }
  }, [deliveryType, pickupAddress, dropoffAddress]);

  // One setter for BOTH card sections (hero chooser + #dealers cards),
  // the navbar tabs (SELECT_SIGNUP_CARD_EVENT) and the #dealers-* hash:
  // selecting Business/Personal anywhere updates the one shared state.
  const setSignupCard = handleDeliveryTypeChange;

  // ─── "Continue" — the button once the free budget is gone ──────
  // Spec: after the cap, the quote button NEVER calculates again and
  // must not keep the "Instant Quote" label. It opens the signup gate —
  // Business vs Personal is already answered by the delivery type the
  // visitor quoted with — and carries the quote (when one is on screen)
  // plus the typed addresses through signup, exactly like
  // "Sign up and request a delivery" does. No calculation can happen
  // here by construction; the server refuses a 4th one regardless.
  const handleContinueAfterCap = useCallback(() => {
    if (!deliveryType) {
      // Defensive: quoting requires a type, so this is near-unreachable.
      // The delivery-type chooser IS the Business/Personal gate.
      promptDeliveryType();
      return;
    }
    try {
      localStorage.setItem("quoteDraft", JSON.stringify({
        formData: null,
        quoteData: quoteResult ?? null,
        deliveryType,
        pickupAddress,
        dropoffAddress,
      }));
      // Keep the landing memory in sync so "edit addresses" after
      // signup returns to a map that remembers what was typed here.
      localStorage.setItem(
        HOME_QUOTE_PREFILL_KEY,
        JSON.stringify({ deliveryType, pickupAddress, dropoffAddress })
      );
    } catch { /* storage unavailable — signup still works, carry-over just won't */ }
    navigate({ to: deliveryType === "BUSINESS" ? "/auth/dealer-signup" : "/auth/individual-signup" });
  }, [quoteResult, deliveryType, pickupAddress, dropoffAddress, promptDeliveryType, navigate]);

  // ─── "Sign up and request a delivery" ───────────────────────────────
  // One button. Carries the server quote through signup so NOTHING has to
  // be retyped: Personal goes straight into the completion flow (which
  // creates the account inline — email + password + OTP), Business goes to
  // business signup and the quote is saved as a draft on their dashboard
  // (their account needs admin approval before a delivery can be placed).
  const handleSignupAndRequest = useCallback(() => {
    if (!quoteResult?.id) {
      // No server quote yet (or the last one failed). With the guest
      // budget gone, a calculation attempt would only 429 — open the
      // signup gate with what we have instead (same as "Continue").
      if (quoteCapReached) {
        handleContinueAfterCap();
        return;
      }
      handleCalculateEstimate({ scrollToEstimate: true });
      return;
    }
    try {
      localStorage.setItem("quoteDraft", JSON.stringify({
        formData: null,
        quoteData: quoteResult,
        deliveryType,
        pickupAddress,
        dropoffAddress,
      }));
    } catch { /* storage unavailable */ }
    if (deliveryType === "BUSINESS") {
      navigate({ to: "/auth/dealer-signup" });
    } else {
      // Personal: signup FIRST (same pattern as business — signup and
      // delivery creation are NOT mixed on one page). The quoteDraft stays
      // in localStorage: the signup page shows the saved request with the
      // "Use the same addresses?" confirm, and after signup (private
      // customers are auto-approved → logged in) they land on the
      // pre-filled delivery form to complete the request.
      navigate({ to: "/auth/individual-signup" });
    }
  }, [quoteResult, deliveryType, pickupAddress, dropoffAddress, pickupCoords, dropoffCoords, handleCalculateEstimate, quoteCapReached, handleContinueAfterCap, navigate]);

  // ─── "Request a Delivery" arrival — the form must ACTIVATE ──────────
  // The CTA used to only scroll to #quote with no other feedback, which
  // read as broken. There is now ONE activation behavior with two
  // triggers:
  //   • in-page CTAs (navbar / right nav / mobile menu) dispatch the
  //     "101drivers:activate-quote" event (useRequestDelivery)
  //   • cross-page arrivals land on /home#quote and the mount pass below
  //     routes through the same routine
  // With a delivery type on file: glide to the address card and FOCUS
  // "From Where" — its lime focus ring is the visible activation.
  // Without one: glow the type chooser (ring + pulsing wash) — the
  // address fields are disabled until a type is picked, so the chooser
  // IS the next step, and the glow makes the scroll impossible to miss.
  const activateQuoteForm = useCallback(() => {
    if (deliveryType) {
      document
        .getElementById("quote-inputs")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
      // preventScroll: the smooth glide above owns the viewport; a plain
      // focus() would jump-scroll and cut it short. The short delay lets
      // the glide get going, then the ring paints on arrival.
      setTimeout(() => {
        document.getElementById("quote-from-input")?.focus({ preventScroll: true });
      }, 350);
    } else {
      promptDeliveryType();
    }
  }, [deliveryType, promptDeliveryType]);

  // In-page CTA trigger (same-page "Request a Delivery" clicks).
  useEffect(() => {
    const onActivateQuote = () => activateQuoteForm();
    window.addEventListener(ACTIVATE_QUOTE_EVENT, onActivateQuote);
    return () => window.removeEventListener(ACTIVATE_QUOTE_EVENT, onActivateQuote);
  }, [activateQuoteForm]);

  // ─── Signup-card selection (Business/Personal tabs → #dealers) ────
  // Same-page: the navbar tab scrolls to #dealers and dispatches
  // "101drivers:select-signup-card"; this listener colors the matching
  // card. (The navbar already did the scrolling — this only swaps color.)
  useEffect(() => {
    const onSelectSignupCard = (e: Event) => {
      const card = (e as CustomEvent<{ card?: SignupCard }>).detail?.card;
      if (card === "BUSINESS" || card === "PERSONAL") setSignupCard(card);
    };
    window.addEventListener(SELECT_SIGNUP_CARD_EVENT, onSelectSignupCard);
    return () => window.removeEventListener(SELECT_SIGNUP_CARD_EVENT, onSelectSignupCard);
  }, []);

  // Cross-page arrival / refresh with the card in the URL
  // (#dealers-business | #dealers-personal): no element carries that id,
  // so TanStack can't auto-scroll — glide to the #dealers section and
  // apply the card color here. Plain #dealers keeps native behavior and
  // the neutral no-selection look.
  useEffect(() => {
    try {
      const hash = window.location.hash;
      const match = hash.match(/^#dealers-(business|personal)$/i);
      if (!match) return;
      setSignupCard(match[1].toUpperCase() as SignupCard);
      const t = setTimeout(() => {
        document
          .getElementById("dealers")
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 150);
      return () => clearTimeout(t);
    } catch { /* ignore */ }
  }, []);

  // Cross-page arrival (privacy/terms CTA → /home#quote) and the
  // same-hash re-run when the visitor answers the chooser: deps follow
  // activateQuoteForm, so picking a delivery type while the URL still
  // says #quote glides straight to the freshly-enabled address card —
  // the form activates the moment the chooser is answered.
  useEffect(() => {
    try {
      if (window.location.hash !== "#quote") return;
      const t = setTimeout(activateQuoteForm, 150);
      return () => clearTimeout(t);
    } catch { /* ignore */ }
  }, [activateQuoteForm]);

  // ─── Dealer / investor lead submissions ─────────────────────────────
  const submitDealerLead = useCreate(`${import.meta.env.VITE_API_URL}/api/dealerLeads/public`, {
    fetchWithoutRefresh: true,
    publicEndpoint: true, // Skip token refresh on 401 - this is a public endpoint
    onSuccess: () => {
      setDealerLeadSuccess(true);
      setDealerLeadForm({ businessName: '', contactName: '', email: '', phone: '', message: '' });
      setDealerPhoneDisplay('');
      toast.success('Thank you! We\'ll be in touch soon.');
    },
    onError: (error: Error) => {
      toast.error(error.message || 'Failed to submit. Please try again.');
    },
  });

  // Investor lead submission
  const submitInvestorLead = useCreate(`${import.meta.env.VITE_API_URL}/api/investorLeads/public`, {
    fetchWithoutRefresh: true,
    publicEndpoint: true, // Skip token refresh on 401 - this is a public endpoint
    onSuccess: () => {
      setInvestorLeadSuccess(true);
      setInvestorLeadForm({ name: '', email: '', message: '' });
      toast.success('Thank you for your interest! We\'ll be in touch.');
    },
    onError: (error: Error) => {
      toast.error(error.message || 'Failed to submit. Please try again.');
    },
  });

  const handleDealerLeadSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!dealerLeadForm.businessName || !dealerLeadForm.email) {
      toast.error('Business name and email are required');
      return;
    }
    submitDealerLead.mutate(dealerLeadForm);
  };

  const handleInvestorLeadSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!investorLeadForm.name || !investorLeadForm.email) {
      toast.error('Name and email are required');
      return;
    }
    submitInvestorLead.mutate(investorLeadForm);
  };

  // Delivery process steps — customer-facing
  const deliverySteps = [
    {
      step: 1,
      title: "Pickup",
      description:
        "Driver arrives, shows ID, introduces himself, and gets the authorization PIN from you. Takes GPS-stamped photos of the car, odometer reading, and VIN. Enters the last four digits of the VIN to start the delivery and live tracking.",
      icon: Camera,
    },
    {
      step: 2,
      title: "Drop-Off",
      description:
        "Final inspection with GPS-stamped photos of the car and final odometer reading at the delivery location. Keys handed over.",
      icon: KeyRound,
    },
    {
      step: 3,
      title: "Proof",
      description:
        "You receive a detailed email report of the delivery. Full report is also available on your dashboard.",
      icon: FileText,
    },
    {
      step: 4,
      title: "Payment",
      description:
        "Only after successful delivery — no upfront fees.",
      icon: CreditCard,
    },
    {
      step: 5,
      title: "Insurance",
      description:
        "Drivers are fully covered between pickup and drop-off.",
      icon: Shield,
    },
  ];

  // Hero features
  const heroFeatures = [
    {
      title: "Route + Miles",
      description: "Map autocomplete (CA only).",
      icon: Map,
    },
    {
      title: "Notifications",
      description: "Email-first, SMS optional.",
      icon: Mail,
    },
  ];

  // Footer — the shared public footer (Customers / Drivers / Company
  // + social + legal). Single source of truth:
  // src/components/shared/SiteFooter.tsx
  const Footer = () => <SiteFooter />;


  return (
    <div className="min-h-screen bg-[#F8F9FA] dark:bg-slate-950" style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}>
      <SEOHead
        title="101 Drivers — Car Pickup & Delivery Service in California | Flat Rate"
        description="California's flat-rate car pickup & delivery service. Dealers & individuals get instant quotes, real-time GPS tracking, and insured vehicle transport across California."
        canonicalUrl="https://101drivers.com/"
      />
      <NavBar />
      <main className="w-full">
        {/* ── SEO: DeliveryService & LocalBusiness structured data (JSON-LD) ── */}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@type": "DeliveryService",
              name: "101 Drivers",
              description:
                "California's premier vehicle delivery service. Flat-rate car pickup & delivery across California with real-time GPS tracking and full insurance.",
              url: "https://101drivers.com/",
              image: "https://101drivers.com/assets/101drivers-logo.jpg",
              telephone: "+1-424-313-2168",
              email: "support@101drivers.com",
              priceRange: "$$",
              address: {
                "@type": "PostalAddress",
                addressLocality: "Santa Monica",
                addressRegion: "CA",
                addressCountry: "US",
              },
              geo: {
                "@type": "GeoCoordinates",
                latitude: 34.0195,
                longitude: -118.4912,
              },
              areaServed: [
                { "@type": "AdministrativeArea", name: "Los Angeles County" },
                { "@type": "AdministrativeArea", name: "Orange County" },
                { "@type": "AdministrativeArea", name: "Riverside County" },
                { "@type": "AdministrativeArea", name: "San Bernardino County" },
                { "@type": "AdministrativeArea", name: "Ventura County" },
                { "@type": "AdministrativeArea", name: "Santa Barbara County" },
                { "@type": "AdministrativeArea", name: "San Diego County" },
                { "@type": "State", name: "California" },
              ],
              knowsAbout: [
                "Vehicle delivery",
                "Car pickup and delivery",
                "Dealer vehicle transport",
                "Flat-rate car delivery",
                "Automotive logistics",
              ],
              sameAs: sameAsProfiles,
            }),
          }}
        />
        {/* ── SEO: Service structured data ── */}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@type": "Service",
              name: "Flat-Rate Car Pickup & Delivery Service",
              serviceType: "Vehicle delivery",
              provider: {
                "@type": "DeliveryService",
                name: "101 Drivers",
                telephone: "+1-424-313-2168",
                url: "https://101drivers.com/",
              },
              areaServed: {
                "@type": "State",
                name: "California",
              },
              description:
                "Flat-rate car pickup & delivery with real-time GPS tracking, photo proof, and full insurance. For dealerships and individuals.",
              offers: {
                "@type": "Offer",
                priceCurrency: "USD",
                // Price + description pull from the LIVE admin-configured
                // pricing config when available, falling back to the
                // hard-coded advertised rate. This keeps the SEO
                // structured data in sync with whatever the admin set
                // (no more duplicate hard-coded $101 / 25 / $1.80 strings).
                price: advertisedRate.baseFee.toFixed(2),
                description: advertisedRate.description,
              },
            }),
          }}
        />
        {/* ── SEO: BreadcrumbList structured data ── */}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@type": "BreadcrumbList",
              itemListElement: [
                {
                  "@type": "ListItem",
                  position: 1,
                  name: "Home",
                  item: "https://101drivers.com/",
                },
              ],
            }),
          }}
        />
        {/* ===== SECTION 1 — Instant Quote Entry ===== */}
        <section className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 pt-8 lg:pt-12 pb-6">
          {/* Hero heading */}
          <div>
            <h1 className="text-4xl sm:text-5xl lg:text-[44px] font-black leading-tight text-slate-900 dark:text-white">
              Car Pickup & Delivery <span className="text-[#a9ce42]">Across SoCal</span>
            </h1>
            <div className="inline-flex items-center gap-2 text-lime-500 font-black text-[11px] uppercase tracking-widest mt-2">
              <Bolt className="h-4 w-4" />
              Instant Quote
            </div>
            <p className="text-sm lg:text-base text-slate-500 dark:text-slate-400 mt-3 leading-relaxed">
              Pickup from our LA-area zone. Drop-off anywhere in California. Service is available in California only.
            </p>
          </div>

          {/* ── Delivery type selector — the first interactive element ── */}
          {/* Requirement: sits directly under the hero heading + Instant
              Quote line, BEFORE the address fields. New visitors start with
              NO type selected — both cards render in the light style and the
              address fields below stay disabled until a card is tapped.
              Tapping a disabled address field scrolls back here and glows
              this section (ring + shadow + pulsing wash) until a type is
              picked. */}
          <div
            id="quote"
            className={cn(
              "mt-6 scroll-mt-24 relative rounded-2xl p-3 -m-3 transition-all duration-300",
              typeHighlight && "ring-2 ring-lime-400 shadow-2xl shadow-lime-500/25"
            )}
          >
            {typeHighlight && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 rounded-2xl bg-lime-400/10 animate-pulse"
              />
            )}
            {isLoggedInCustomer && savedPrefill.deliveryType ? (
              // Logged-in customers who actually chose a type before — show
              // their saved choice as a chip instead of the two cards. A
              // customer who never picked one still sees the chooser (the
              // old code defaulted the chip to "Business", which read as a
              // saved choice that never happened).
              <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-slate-900 dark:bg-white text-white dark:text-slate-950 text-xs font-black">
                <Check className="h-4 w-4 text-lime-400 dark:text-lime-600" />
                {deliveryType === "BUSINESS" ? "Business Delivery" : "Personal Delivery"} — your saved choice
              </div>
            ) : (
              <>
                <h2 className="text-lg sm:text-xl font-black text-slate-900 dark:text-white">
                  Choose your delivery type
                </h2>
                <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {/* Business Delivery — the SELECTED card is always the dark
                      bg-slate-900 one, whichever type is selected; the
                      unselected card falls back to the light style. */}
                  <button
                    type="button"
                    onClick={() => handleDeliveryTypeChange("BUSINESS")}
                    aria-pressed={deliveryType === "BUSINESS"}
                    className={`relative text-left p-4 sm:p-5 rounded-2xl transition-all duration-150 ${
                      deliveryType === "BUSINESS"
                        ? "bg-slate-900 dark:bg-slate-800 text-white ring-2 ring-lime-400 ring-offset-2 ring-offset-white dark:ring-offset-slate-950 shadow-lg"
                        : "bg-white dark:bg-slate-900 text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 opacity-80 hover:opacity-100"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-black text-sm sm:text-base flex items-center gap-2">
                        <Building
                          className={`h-4 w-4 ${
                            deliveryType === "BUSINESS"
                              ? "text-lime-400"
                              : "text-lime-600 dark:text-lime-400"
                          }`}
                        />
                        Business Delivery
                      </span>
                      {deliveryType === "BUSINESS" && (
                        <span className="w-6 h-6 rounded-full bg-lime-400 flex items-center justify-center shrink-0">
                          <Check className="h-4 w-4 text-slate-950" />
                        </span>
                      )}
                    </div>
                    <p
                      className={`text-xs mt-2 leading-relaxed ${
                        deliveryType === "BUSINESS"
                          ? "text-slate-300 dark:text-slate-400"
                          : "text-slate-500 dark:text-slate-400"
                      }`}
                    >
                      For dealerships, rental companies, and other businesses needing vehicle delivery services
                    </p>
                    <p
                      className={`text-[10px] mt-2 font-black uppercase tracking-widest ${
                        deliveryType === "BUSINESS"
                          ? "text-lime-400"
                          : "text-lime-600 dark:text-lime-400"
                      }`}
                    >
                      $101 prepaid · flat rate
                    </p>
                  </button>

                  {/* Personal Delivery — same rule: selected = dark
                      bg-slate-900, unselected = light. */}
                  <button
                    type="button"
                    onClick={() => handleDeliveryTypeChange("PERSONAL")}
                    aria-pressed={deliveryType === "PERSONAL"}
                    className={`relative text-left p-4 sm:p-5 rounded-2xl transition-all duration-150 ${
                      deliveryType === "PERSONAL"
                        ? "bg-slate-900 dark:bg-slate-800 text-white ring-2 ring-lime-500 ring-offset-2 ring-offset-white dark:ring-offset-slate-950 shadow-lg"
                        : "bg-white dark:bg-slate-900 text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 opacity-80 hover:opacity-100"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-black text-sm sm:text-base flex items-center gap-2">
                        <User
                          className={`h-4 w-4 ${
                            deliveryType === "PERSONAL"
                              ? "text-lime-400"
                              : "text-lime-600 dark:text-lime-400"
                          }`}
                        />
                        Personal Delivery
                      </span>
                      {deliveryType === "PERSONAL" && (
                        <span className="w-6 h-6 rounded-full bg-lime-500 flex items-center justify-center shrink-0">
                          <Check className="h-4 w-4 text-slate-950" />
                        </span>
                      )}
                    </div>
                    <p
                      className={`text-xs mt-2 leading-relaxed ${
                        deliveryType === "PERSONAL"
                          ? "text-slate-300 dark:text-slate-400"
                          : "text-slate-500 dark:text-slate-400"
                      }`}
                    >
                      For individuals who need their own car moved from point A to point B
                    </p>
                    <p
                      className={`text-[10px] mt-2 font-black uppercase tracking-widest ${
                        deliveryType === "PERSONAL"
                          ? "text-lime-400"
                          : "text-lime-600 dark:text-lime-400"
                      }`}
                    >
                      A-B-C prepaid · distance-based
                    </p>
                  </button>
                </div>
              </>
            )}
          </div>

          {/* Input panel card */}
          <Card id="quote-inputs" className="mt-5 rounded-2xl shadow-lg border-slate-200/70 dark:border-slate-800 scroll-mt-24">
            <CardContent className="p-4 sm:p-5">
              <div className="space-y-3">
                {/* From input */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                    From Where
                  </Label>
                  <div className="relative">
                    <LocationAutocomplete
                      key="pickup"
                      id="quote-from-input"
                      value={pickupAddress}
                      onChange={setPickupAddress}
                      onPlaceSelect={handlePickupSelect}
                      onClear={handlePickupClear}
                      onReject={() => {
                        // Address was outside the configured bounds — tell the user
                        // WHY the field was cleared so they know to enter a CA address.
                        setPickupAddress("");
                        setPickupCoords(null);
                        setPickupInZone(false);
                        setPickupError("This address is outside California. Please enter a pickup address inside CA.");
                        setDistance(null);
                        setQuoteResult(null);
                        lastQuotedKeyRef.current = null;
                        routeVersionRef.current += 1;
                        toast.error("Outside California", {
                          description: "Pickup must be inside California. Please enter a CA address.",
                        });
                      }}
                      placeholder="Enter address in pickup area"
                      isLoaded={isLoaded}
                      icon={<Target className="h-4 w-4 text-slate-400" />}
                      strictBounds={true}
                      bounds={{
                        north: 34.050,
                        south: 33.930,
                        east: -118.350,
                        west: -118.520,
                      }}
                      disabled={!deliveryType}
                    />
                    {/* No type chosen yet → the input itself is disabled (a
                        disabled input never fires click events), so this
                        invisible overlay catches the tap and bounces the
                        visitor up to the type chooser with a highlight. */}
                    {!deliveryType && (
                      <button
                        type="button"
                        aria-label="Choose a delivery type first"
                        onClick={promptDeliveryType}
                        className="absolute inset-0 z-30 rounded-2xl cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-lime-500"
                      />
                    )}
                  </div>
                  {pickupError && (
                    <p className={cn(
                      "text-xs mt-1 font-semibold",
                      pickupInZone === false ? "text-red-600 bg-red-50 dark:bg-red-900/20 px-2 py-1 rounded-lg" : "text-red-500"
                    )}>
                      {pickupInZone === false
                        ? "Must be in our Westside zone."
                        : pickupError
                      }
                    </p>
                  )}
                </div>

                {/* To input */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                    To Where
                  </Label>
                  <div className="relative">
                    <LocationAutocomplete
                      key="dropoff"
                      value={dropoffAddress}
                      onChange={setDropoffAddress}
                      onPlaceSelect={handleDropoffSelect}
                      onClear={handleDropoffClear}
                      onReject={() => {
                        // Address was outside the configured bounds — tell the user
                        // WHY the field was cleared so they know to enter a CA address.
                        setDropoffAddress("");
                        setDropoffCoords(null);
                        setDropoffError("This address is outside California. Please enter a drop-off address inside CA.");
                        setDistance(null);
                        setQuoteResult(null);
                        lastQuotedKeyRef.current = null;
                        routeVersionRef.current += 1;
                        toast.error("Outside California", {
                          description: "Drop-off must be inside California. Please enter a CA address.",
                        });
                      }}
                      placeholder="Anywhere in SoCal"
                      isLoaded={isLoaded}
                      icon={<Flag className="h-4 w-4 text-slate-400" />}
                      strictBounds={true}
                      bounds={{
                        north: 35.2,
                        south: 32.5,
                        east: -114.8,
                        west: -120.8,
                      }}
                      disabled={!deliveryType}
                    />
                    {/* Same guidance as the pickup field — tap without a
                        chosen type → scroll to the chooser + highlight. */}
                    {!deliveryType && (
                      <button
                        type="button"
                        aria-label="Choose a delivery type first"
                        onClick={promptDeliveryType}
                        className="absolute inset-0 z-30 rounded-2xl cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-lime-500"
                      />
                    )}
                  </div>
                  {dropoffError && (
                    <p className="text-xs text-red-500 mt-1">{dropoffError}</p>
                  )}
                </div>

                {/* Quote button — says what it will do: "Instant Quote"/
                    "Recalculate" while the guest has budget left,
                    "Continue" once today's free quotes are spent (opens
                    the signup gate — never a 4th calculation). */}
                <a
                  href="#estimate"
                  onClick={(e) => {
                    e.preventDefault();
                    if (quoteCapReached) {
                      handleContinueAfterCap();
                      return;
                    }
                    handleCalculateEstimate({ scrollToEstimate: true });
                  }}
                  className={`w-full px-6 py-3.5 rounded-2xl bg-lime-500 text-slate-950 hover:bg-lime-600 hover:shadow-lg hover:shadow-lime-500/20 font-extrabold transition flex items-center justify-center gap-2 ${
                    !quoteCapReached &&
                    (isLoadingQuote || !pickupAddress || !dropoffAddress || pickupInZone === false)
                      ? "opacity-50 pointer-events-none"
                      : ""
                  }`}
                >
                  {quoteCapReached
                    ? "Continue"
                    : isLoadingQuote
                      ? "Calculating..."
                      : quoteResult
                        ? "Recalculate"
                        : "Instant Quote"}
                  {!isLoadingQuote && <ArrowRight className="h-4 w-4" />}
                </a>
              </div>
            </CardContent>
          </Card>
        </section>

        {/* ===== SECTION 2 — Map View ===== */}
        <section className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 pb-6">
          <div className="relative w-full h-[340px] sm:h-[420px] lg:h-[560px] rounded-2xl overflow-hidden">

            <>
              <RouteMap
                  pickup={pickupCoords}
                  dropoff={dropoffCoords}
                  isLoaded={isLoaded}
                  zones={zones}
                  initialCenter={{ lat: 33.98, lng: -118.45 }}
                  initialZoom={12}
                  fitZonesBounds={!pickupCoords && !dropoffCoords}
                  showMapTypeControl={true}
                />

                {/* Gradient overlay */}
                <div className="absolute inset-0 bg-gradient-to-b from-black/40 via-transparent to-black/60 z-[1] pointer-events-none" />

                {/* "Pickup Area Only" centered overlay — only when no route */}
                {!quoteResult && (
                  <div className="absolute inset-0 flex items-center justify-center z-[2] pointer-events-none px-4">
                    <div className="text-center mt-[-50px]">
                      <p className="text-white font-black text-xl sm:text-2xl lg:text-3xl drop-shadow-[0_2px_12px_rgba(0,0,0,0.8)]">
                        Pickup Zone
                      </p>
                      <p className="text-white/80 text-[10px] sm:text-xs mt-1.5 max-w-xs mx-auto drop-shadow-[0_1px_6px_rgba(0,0,0,0.6)] leading-relaxed">
                        Current pickup zone
                      </p>
                      <p className="text-white/80 text-[10px] sm:text-xs mt-1.5 max-w-xs mx-auto drop-shadow-[0_1px_6px_rgba(0,0,0,0.6)] leading-relaxed">
                        Santa Monica, Venice, Marina del Rey, Playa del Rey, Culver City, Westchester, West LA &amp; nearby — drop-offs go anywhere in California
                      </p>
                    </div>
                  </div>
                )}

                {/* Dealerships Welcome badge — top-right */}
                <div className="absolute top-3 right-3 z-10">
                  <div className="bg-lime-100/95 dark:bg-lime-900/80 backdrop-blur px-3 py-1.5 rounded-full text-[10px] font-extrabold text-slate-900 dark:text-white shadow-lg flex items-center gap-1.5 border border-lime-200 dark:border-lime-700">
                    <Car className="h-3.5 w-3.5 text-lime-600 dark:text-lime-400" />
                    Dealerships Welcome
                  </div>
                </div>

                {/* Distance badge — top-left (when route available) */}
                {quoteResult && (
                  <div className="absolute top-3 left-3 z-10">
                    <Badge variant="secondary" className="gap-2 px-3 py-1.5 backdrop-blur bg-white/95 dark:bg-slate-900/95 shadow-lg border border-slate-200 dark:border-slate-700">
                      <Ruler className="h-3.5 w-3.5 text-lime-500" />
                      <span className="text-[10px] font-black uppercase tracking-widest">
                        {Math.round(quoteResult.distanceMiles)} miles
                      </span>
                    </Badge>
                  </div>
                )}

                {/* Route label — bottom-left (when route available) */}
                {quoteResult && (
                  <div className="absolute bottom-3 left-3 bg-white/95 dark:bg-slate-900/95 backdrop-blur px-3 py-2 rounded-2xl text-xs font-extrabold text-slate-900 dark:text-white shadow-lg flex items-center gap-2 border border-slate-200 dark:border-slate-700 z-10">
                    <Navigation className="h-4 w-4 text-lime-500" />
                    {pickupAddress || 'From'} → {dropoffAddress || 'To'}
                  </div>
                )}

                {/* Zone legend — bottom-right */}
                <div className="absolute bottom-3 right-3 z-10">
                  <div className="bg-white/95 dark:bg-slate-900/95 backdrop-blur px-2.5 py-1.5 rounded-xl text-[9px] font-bold text-slate-700 dark:text-slate-300 shadow-lg flex items-center gap-1.5 border border-slate-200 dark:border-slate-700">
                    <span className="w-2.5 h-2.5 rounded-sm bg-[#39FF14] inline-block shrink-0" />
                    Green area = Pickup Zone
                  </div>
                </div>
              </>
          </div>
        </section>

        {/* ===== SECTION 3 — Price Estimate ===== */}
        <section
          id="estimate"
          ref={estimateRef}
          className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 pb-8 scroll-mt-4"
        >
          <Card className="rounded-2xl border-slate-200/70 dark:border-slate-800 overflow-hidden">
            <CardContent className="p-5 sm:p-6">
              {!quoteResult ? (
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
                    <Ruler className="h-5 w-5 text-slate-400" />
                  </div>
                  <div>
                    <p className="text-sm font-bold text-slate-900 dark:text-white">Service Price</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {deliveryType === "BUSINESS"
                        ? `${advertisedRate.description} Enter pickup and drop-off to see your real price.`
                        : "A-B-C distance-based pricing. Enter pickup and drop-off to see your real price — computed by our pricing engine, not an estimate."}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="space-y-5">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <h3 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white">
                        Service Price
                      </h3>
                      <div className="flex flex-wrap items-center gap-2 mt-2">
                        <Badge variant="secondary" className="gap-1.5 px-3 py-1.5">
                          <Ruler className="h-3.5 w-3.5 text-lime-500" />
                          <span className="text-[11px] font-black uppercase tracking-widest">
                            {Math.round(quoteResult.distanceMiles)} miles
                          </span>
                        </Badge>
                        <Badge variant="outline" className="gap-1.5 px-3 py-1.5 border-lime-300 dark:border-lime-700 text-lime-700 dark:text-lime-300">
                          <Bolt className="h-3.5 w-3.5" />
                          <span className="text-[11px] font-black uppercase tracking-widest">
                            {deliveryType === "BUSINESS" ? "Business · Flat Rate" : "Personal · A-B-C Rate"}
                          </span>
                        </Badge>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-3xl sm:text-4xl font-black text-lime-500">
                        ${quoteResult.estimatedPrice.toFixed(2)}
                      </p>
                      <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mt-0.5">
                        {deliveryType === "BUSINESS" ? "flat rate · prepaid" : "A-B-C rate · prepaid"}
                      </p>
                    </div>
                  </div>

                  {/* Real fee breakdown — straight from the server pricing
                      engine's feesBreakdown (same engine that bills the
                      delivery — no example framing). */}
                  {quoteResult?.feesBreakdown && (
                    <div className="space-y-1">
                      {/* {typeof quoteResult.feesBreakdown.baseFare === "number" && (
                        <div className="flex justify-between items-center py-1.5 border-t border-slate-100 dark:border-slate-800">
                          <span className="text-slate-600 dark:text-slate-400 text-sm font-semibold">
                            Base transportation{quoteResult.feesBreakdown.flatMilesAllowance ? ` (covers first ${quoteResult.feesBreakdown.flatMilesAllowance} mi)` : ""}
                          </span>
                          <span className="font-black text-sm text-slate-900 dark:text-white">
                            ${quoteResult.feesBreakdown.baseFare.toFixed(2)}
                          </span>
                        </div>
                      )}
                      {typeof quoteResult.feesBreakdown.distanceCharge === "number" && quoteResult.feesBreakdown.distanceCharge > 0 && (
                        <div className="flex justify-between items-center py-1.5">
                          <span className="text-slate-600 dark:text-slate-400 text-sm font-semibold">
                            Distance charge{quoteResult.feesBreakdown.billedMiles ? ` (${Number(quoteResult.feesBreakdown.billedMiles).toFixed(1)} mi)` : ""}
                          </span>
                          <span className="font-black text-sm text-slate-900 dark:text-white">
                            ${quoteResult.feesBreakdown.distanceCharge.toFixed(2)}
                          </span>
                        </div>
                      )}
                      {typeof quoteResult.feesBreakdown.insuranceFee === "number" && quoteResult.feesBreakdown.insuranceFee > 0 && (
                        <div className="flex justify-between items-center py-1.5">
                          <span className="text-slate-600 dark:text-slate-400 text-sm font-semibold">
                            Insurance
                          </span>
                          <span className="font-black text-sm text-slate-900 dark:text-white">
                            ${quoteResult.feesBreakdown.insuranceFee.toFixed(2)}
                          </span>
                        </div>
                      )}
                      {typeof quoteResult.feesBreakdown.transactionFee === "number" && quoteResult.feesBreakdown.transactionFee > 0 && (
                        <div className="flex justify-between items-center py-1.5">
                          <span className="text-slate-600 dark:text-slate-400 text-sm font-semibold">
                            Transaction fee
                          </span>
                          <span className="font-black text-sm text-slate-900 dark:text-white">
                            ${quoteResult.feesBreakdown.transactionFee.toFixed(2)}
                          </span>
                        </div>
                      )} */}
                      <div className="flex justify-between items-center pt-2 mt-1 border-t border-slate-200 dark:border-slate-700">
                        <span className="text-slate-900 dark:text-white text-sm font-extrabold">
                          Total — prepaid
                        </span>
                        <span className="font-black text-base text-lime-600 dark:text-lime-400">
                          ${quoteResult.estimatedPrice.toFixed(2)}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Disclaimer */}
                  <div className="flex gap-2 p-3 bg-amber-50 dark:bg-amber-900/10 rounded-xl border border-amber-100 dark:border-amber-900/30">
                    <Info className="h-4 w-4 text-amber-500 shrink-0 mt-0.5" />
                    <p className="text-[10px] text-amber-900 dark:text-amber-200 leading-normal font-medium">
                      Scheduling depends on driver availability and operational policy.
                    </p>
                  </div>

                  {/* Out of zone error */}
                  {pickupInZone === false && (
                    <div className="p-3 bg-red-50 dark:bg-red-900/10 rounded-xl border border-red-200 dark:border-red-900/30">
                      <div className="flex gap-2">
                        <AlertTriangle className="h-4 w-4 text-red-500 shrink-0 mt-0.5" />
                        <p className="text-[10px] text-slate-600 dark:text-slate-400 leading-normal">
                          Pickup is outside our Westside zone. Service isn&apos;t available here yet.
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Action buttons */}
                  <div className="flex flex-col sm:flex-row gap-3">
                    <button
                      type="button"
                      onClick={handleSignupAndRequest}
                      className={`flex-1 font-extrabold rounded-2xl py-3.5 text-center transition shadow-lg text-sm block ${
                        pickupInZone !== false
                          ? "bg-slate-900 dark:bg-white dark:text-slate-950 text-white hover:opacity-90"
                          : "bg-gray-400 text-gray-600 cursor-not-allowed pointer-events-none"
                      }`}
                    >
                      Sign up and request a delivery
                    </button>
                    {/* <Button variant="outline" className="flex-1 py-3.5 rounded-2xl font-extrabold text-sm">
                      Save Quote
                    </Button> */}
                    <a
                      href="/driver-onboarding"
                      className="flex-1 font-extrabold rounded-2xl py-3.5 text-center transition shadow-lg text-sm block border-2 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-600"
                    >
                      <Truck className="h-4 w-4 inline mr-1.5" />
                      I&apos;m a Driver
                    </a>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </section>

        {/* ===== SECTION 4 — Create Your Account ===== */}
        <section className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-10 lg:py-14">
          <div className="max-w-3xl">
            <h2 className="text-2xl sm:text-3xl lg:text-4xl font-black text-slate-900 dark:text-white leading-tight">
              Create your account
            </h2>

            {/* Three step cards */}
            <div className="mt-6 grid grid-cols-1 sm:grid-cols-3 gap-4">
              {/* Card 1 — Get a quote */}
              <div className="flex items-start gap-3 p-4 rounded-2xl bg-[#F5F5F5] dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800">
                <div className="w-9 h-9 rounded-lg bg-lime-500/15 flex items-center justify-center shrink-0">
                  <MapPinned className="h-5 w-5 text-lime-500" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-extrabold text-sm text-slate-900 dark:text-white leading-snug">
                    Get a quote
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                    Pickup &amp; drop-off (CA only). See route and price.
                  </p>
                </div>
              </div>

              {/* Card 2 — Add details */}
              <div className="flex items-start gap-3 p-4 rounded-2xl bg-[#F5F5F5] dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800">
                <div className="w-9 h-9 rounded-lg bg-lime-500/15 flex items-center justify-center shrink-0">
                  <ClipboardCheck className="h-5 w-5 text-lime-500" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-extrabold text-sm text-slate-900 dark:text-white leading-snug">
                    Add details
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                    Vehicle details, schedule, and contacts.
                  </p>
                </div>
              </div>

              {/* Card 3 — Track & pay */}
              <div className="flex items-start gap-3 p-4 rounded-2xl bg-[#F5F5F5] dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800">
                <div className="w-9 h-9 rounded-lg bg-lime-500/15 flex items-center justify-center shrink-0">
                  <CreditCard className="h-5 w-5 text-lime-500" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-extrabold text-sm text-slate-900 dark:text-white leading-snug">
                    Track &amp; pay
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                    Track your delivery in real time, pay securely, and receive proof.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ===== SECTION 5 — How the Service Works ===== */}
        <section id="how" className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-10 lg:py-14 scroll-mt-24">
          <div>
            <h2 className="text-2xl sm:text-3xl lg:text-4xl font-black text-slate-900 dark:text-white leading-tight">
              How It Works
            </h2>
            <p className="text-base text-slate-400 dark:text-slate-500 mt-2 italic">
              We handle every mile like it&apos;s ours.
            </p>

            {/* Delivery step cards — grid on desktop, stack on mobile */}
            <div className="mt-8 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
              {deliverySteps.map((step) => {
                const Icon = step.icon;
                return (
                  <div
                    key={step.step}
                    className="flex flex-col items-center text-center p-5 rounded-2xl bg-[#F5F5F5] dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800"
                  >
                    <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                      <Icon className="h-5 w-5 text-[#00C853]" />
                    </div>
                    <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest mt-3">
                      Step {step.step}
                    </span>
                    <h3 className="font-extrabold text-sm text-slate-900 dark:text-white mt-1">
                      {step.title}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-2 leading-relaxed">
                      {step.description}
                    </p>
                  </div>
                );
              })}
            </div>

            {/* Footer text */}
            <p className="text-xs text-slate-400 dark:text-slate-500 mt-6 font-medium text-center">
              California service {"\u2022"} LA-area pickups {"\u2022"} 25+ drivers {"\u2022"} No passengers
            </p>
          </div>
        </section>

        {/* ===== SECTION 6 — Signup Choice (Business / Personal) ===== */}
        <section id="dealers" className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-10 lg:py-14 scroll-mt-24">
          <div className="max-w-2xl mx-auto text-center">
            <h2 className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-white mb-2">
              Choose your delivery type.
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 mb-8">
              Sign up or log in to get started — pick the option that fits you.
            </p>
            <div className="flex flex-col sm:flex-row gap-4 max-w-lg mx-auto">
              {/* ── Business / Personal signup cards — the SELECTED one is
                  dark with a lime ring + check, the other stays light.
                  Selection follows the navbar tab that landed here
                  (Business tab → Business card, Personal tab → Personal
                  card), direct clicks, and the #dealers-* hash on
                  arrival. With no choice made yet BOTH cards render
                  neutral, so every selection — including Business — is a
                  visible change. Both cards stay <Link>s to their signup
                  flows. */}
              <Link
                to="/auth/dealer-signup"
                aria-pressed={deliveryType === "BUSINESS"}
                onClick={() => setSignupCard("BUSINESS")}
                className={`flex-1 group relative cursor-pointer rounded-2xl border-2 transition-all duration-200 overflow-hidden ${
                  deliveryType === "BUSINESS"
                    ? "bg-slate-900 dark:bg-slate-800 border-slate-900 dark:border-slate-700 ring-2 ring-lime-500 ring-offset-2 ring-offset-white dark:ring-offset-slate-950 shadow-lg shadow-slate-900/20 dark:shadow-none"
                    : "bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 shadow-lg shadow-slate-200/50 dark:shadow-none hover:shadow-xl hover:border-lime-400 dark:hover:border-lime-500 hover:-translate-y-0.5"
                }`}
              >
                {/* Check badge — marks the card the visitor picked */}
                {deliveryType === "BUSINESS" && (
                  <div className="absolute top-3 right-3 w-6 h-6 rounded-full bg-lime-500 flex items-center justify-center shadow-md">
                    <Check className="w-4 h-4 text-slate-950" strokeWidth={3} />
                  </div>
                )}
                <div className="p-5 sm:p-6 text-left">
                  <div className="flex items-center gap-3 mb-2">
                    <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                      deliveryType === "BUSINESS" ? "bg-white/10" : "bg-slate-100 dark:bg-slate-800"
                    }`}>
                      <Building className={`w-5 h-5 ${
                        deliveryType === "BUSINESS" ? "text-lime-400" : "text-slate-600 dark:text-slate-400 group-hover:text-lime-500"
                      } transition-colors`} />
                    </div>
                    <span className={`text-lg font-extrabold ${
                      deliveryType === "BUSINESS" ? "text-white" : "text-slate-900 dark:text-white"
                    }`}>
                      Business Delivery
                    </span>
                  </div>
                  <p className={`text-sm leading-relaxed ${
                    deliveryType === "BUSINESS" ? "text-slate-300 dark:text-slate-400" : "text-slate-600 dark:text-slate-400"
                  }`}>
                    For dealerships, rental companies, and other business needing vehicle delivery services.
                  </p>
                </div>
              </Link>

              <Link
                to="/auth/individual-signup"
                aria-pressed={deliveryType === "PERSONAL"}
                onClick={() => setSignupCard("PERSONAL")}
                className={`flex-1 group relative cursor-pointer rounded-2xl border-2 transition-all duration-200 overflow-hidden ${
                  deliveryType === "PERSONAL"
                    ? "bg-slate-900 dark:bg-slate-800 border-slate-900 dark:border-slate-700 ring-2 ring-lime-500 ring-offset-2 ring-offset-white dark:ring-offset-slate-950 shadow-lg shadow-slate-900/20 dark:shadow-none"
                    : "bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 shadow-lg shadow-slate-200/50 dark:shadow-none hover:shadow-xl hover:border-lime-400 dark:hover:border-lime-500 hover:-translate-y-0.5"
                }`}
              >
                {deliveryType === "PERSONAL" && (
                  <div className="absolute top-3 right-3 w-6 h-6 rounded-full bg-lime-500 flex items-center justify-center shadow-md">
                    <Check className="w-4 h-4 text-slate-950" strokeWidth={3} />
                  </div>
                )}
                <div className="p-5 sm:p-6 text-left">
                  <div className="flex items-center gap-3 mb-2">
                    <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                      deliveryType === "PERSONAL" ? "bg-white/10" : "bg-slate-100 dark:bg-slate-800"
                    }`}>
                      <UserCircle className={`w-5 h-5 ${
                        deliveryType === "PERSONAL" ? "text-lime-400" : "text-slate-600 dark:text-slate-400 group-hover:text-lime-500"
                      } transition-colors`} />
                    </div>
                    <span className={`text-lg font-extrabold ${
                      deliveryType === "PERSONAL" ? "text-white" : "text-slate-900 dark:text-white"
                    }`}>
                      Personal Delivery
                    </span>
                  </div>
                  <p className={`text-sm leading-relaxed ${
                    deliveryType === "PERSONAL" ? "text-slate-300 dark:text-slate-400" : "text-slate-600 dark:text-slate-400"
                  }`}>
                    For individuals who need their own car moved from point A to point B
                  </p>
                </div>
              </Link>
            </div>

            {/* Login — the "Choose your delivery type" hub covers login too */}
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-6">
              Already have an account?{' '}
              <Link
                to="/auth/dealer-signin"
                className="font-bold text-primary hover:underline"
              >
                Log in
              </Link>
            </p>
          </div>
        </section>

        {/* ===== SECTION 7 — Driver Recruitment ===== */}
        <section id="jointhewaitlist" className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-10 lg:py-14 scroll-mt-24">
          <div className="max-w-3xl mx-auto">
            <Card className="rounded-3xl border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
              <CardContent className="p-6 sm:p-8">
                <div className="flex items-center gap-4">
                  <div className="w-14 h-14 rounded-xl bg-lime-500/15 flex items-center justify-center shrink-0">
                    <ShipWheel className="h-7 w-7 text-lime-500" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <h3 className="text-lg font-black leading-tight text-slate-900 dark:text-white">
                      Be Your Own Boss. Drive Different Cars. Know Your Pay Upfront.
                    </h3>
                    <p className="text-sm font-semibold text-slate-600 dark:text-slate-300 mt-2">
                      Choose when you work and plan your day with full visibility.
                    </p>
                  </div>
                
                </div>
                <div className="mt-7 space-y-2">
                  <h4 className="text-base font-black leading-tight text-slate-900 dark:text-white mb-4">
                    How It Works
                  </h4>
                  <div className="flex items-start gap-2">
                    <Check className="h-4 w-4 text-lime-500 shrink-0 mt-0.5" />
                    <p className="text-xs text-slate-600 dark:text-slate-400">See the exact route, pickup time, and earnings before you accept any job</p>
                  </div>
                  <div className="flex items-start gap-2">
                    <Check className="h-4 w-4 text-lime-500 shrink-0 mt-0.5" />
                    <p className="text-xs text-slate-600 dark:text-slate-400">Drive different cars from one location to another across Los Angeles</p>
                  </div>
                  <div className="flex items-start gap-2">
                    <Check className="h-4 w-4 text-lime-500 shrink-0 mt-0.5" />
                    <p className="text-xs text-slate-600 dark:text-slate-400">Work on your own schedule - no boss, no quotas</p>
                  </div>
                  <div className="flex items-start gap-2">
                    <Check className="h-4 w-4 text-lime-500 shrink-0 mt-0.5" />
                    <p className="text-xs text-slate-600 dark:text-slate-400">Keep 100% of your tips</p>
                  </div>
                  <div className="flex items-start gap-2">
                    <Check className="h-4 w-4 text-lime-500 shrink-0 mt-0.5" />
                    <p className="text-xs text-slate-600 dark:text-slate-400">No Passengers - just you and the car</p>
                  </div>
                  <div className="flex items-start gap-2">
                    <Check className="h-4 w-4 text-lime-500 shrink-0 mt-0.5" />
                    <p className="text-xs text-slate-600 dark:text-slate-400">No car required - you don&apos;t have to worry about gas, insurance, or maintenance</p>
                  </div>
                </div>

                  <div className="mt-7 space-y-2">
                  <h3 className="text-lg font-black leading-tight text-slate-900 dark:text-white mb-4">
                  Requirements
                </h3>
                  <div className="flex items-start gap-2">
                    <Check className="h-4 w-4 text-lime-500 shrink-0 mt-0.5" />
                    <p className="text-xs text-slate-600 dark:text-slate-400">Must be 25 years or older</p>
                  </div>
                  <div className="flex items-start gap-2">
                    <Check className="h-4 w-4 text-lime-500 shrink-0 mt-0.5" />
                    <p className="text-xs text-slate-600 dark:text-slate-400">Valid driver&apos;s license</p>
                  </div>
                  <div className="flex items-start gap-2">
                    <Check className="h-4 w-4 text-lime-500 shrink-0 mt-0.5" />
                    <p className="text-xs text-slate-600 dark:text-slate-400">Clean DMV driving record</p>
                  </div>
                  <div className="flex items-start gap-2">
                    <Check className="h-4 w-4 text-lime-500 shrink-0 mt-0.5" />
                    <p className="text-xs text-slate-600 dark:text-slate-400">Pass a background check</p>
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="text-xs font-black leading-tight text-slate-900 dark:text-white mb-4">Service Area:</span><p className="text-xs text-slate-600 dark:text-slate-400">Greater Los Angeles Area</p>
                  </div>
                  <h3 className="text-lg font-black leading-tight text-slate-900 dark:text-white mb-4">
                  Ready to take control of your schedule?
                </h3>
                </div>

                <div className="mt-6 space-y-2.5">
                  <Link
                    to="/driver-onboarding"
                    className="w-full py-3 rounded-2xl bg-lime-500 text-slate-950 hover:bg-lime-600 hover:shadow-lg hover:shadow-lime-500/20 font-extrabold transition flex items-center justify-center gap-2 text-sm"
                  >
                    Join the Waitlist
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                  <Link
                    to="/driver-signin"
                    className="w-full py-3 rounded-2xl bg-white dark:bg-slate-900 text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 font-extrabold transition flex items-center justify-center gap-2 text-sm"
                  >
                    Already In? Log In
                    <LogIn className="h-4 w-4 text-lime-500" />
                  </Link>
                </div>
              </CardContent>
            </Card>
          </div>
        </section>

        {/* ===== CONDITIONAL: Dealer Lead (separate from 7 sections) ===== */}
        {settings?.dealerLeadEnabled && (
          <section className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-10 lg:py-14 border-t border-slate-200 dark:border-slate-800">
            <div className="max-w-3xl mx-auto">
              <Card className="rounded-3xl border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
                <CardContent className="p-6 sm:p-8">
                  <h3 className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-white">
                    Get Started
                  </h3>
                  <p className="text-sm text-slate-600 dark:text-slate-400 mt-2 leading-relaxed">
                    {settings?.dealerLeadCtaDescription || 'Request a quick call — get onboarded fast.'}
                  </p>

                  {!dealerLeadSuccess ? (
                    <form onSubmit={handleDealerLeadSubmit} className="mt-5 space-y-3">
                      <div className="space-y-1.5">
                        <Label htmlFor="dlBusinessName" className="text-xs font-bold">Business Name *</Label>
                        <div className="relative">
                          <Building className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                          <Input
                            id="dlBusinessName"
                            value={dealerLeadForm.businessName}
                            onChange={(e) => setDealerLeadForm({ ...dealerLeadForm, businessName: e.target.value })}
                            placeholder="ABC Motors"
                            className="h-11 pl-10 rounded-2xl text-sm"
                            required
                          />
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="dlContactName" className="text-xs font-bold">Contact Name</Label>
                        <div className="relative">
                          <User className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                          <Input
                            id="dlContactName"
                            value={dealerLeadForm.contactName}
                            onChange={(e) => setDealerLeadForm({ ...dealerLeadForm, contactName: e.target.value })}
                            placeholder="who we call — e.g., Jane Doe"
                            className="h-11 pl-10 rounded-2xl text-sm"
                          />
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                          <Label htmlFor="dlPhone" className="text-xs font-bold">Phone</Label>
                          <div className="relative">
                            <Phone className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                            <Input
                              id="dlPhone"
                              type="tel"
                              value={dealerPhoneDisplay}
                              onChange={handleDealerPhoneChange}
                              placeholder="(555) 555-5555"
                              className="h-11 pl-10 rounded-2xl text-sm"
                            />
                          </div>
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor="dlEmail" className="text-xs font-bold">Email *</Label>
                          <div className="relative">
                            <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                            <Input
                              id="dlEmail"
                              type="email"
                              value={dealerLeadForm.email}
                              onChange={(e) => setDealerLeadForm({ ...dealerLeadForm, email: e.target.value })}
                              placeholder="owner@abcmotors.com"
                              className="h-11 pl-10 rounded-2xl text-sm"
                              required
                            />
                          </div>
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="dlMessage" className="text-xs font-bold">Message</Label>
                        <Textarea
                          id="dlMessage"
                          value={dealerLeadForm.message}
                          onChange={(e) => setDealerLeadForm({ ...dealerLeadForm, message: e.target.value })}
                          placeholder="Tell us about your needs..."
                          className="rounded-2xl min-h-[70px] text-sm"
                        />
                      </div>
                      <Button
                        type="submit"
                        disabled={submitDealerLead.isPending}
                        className="w-full bg-lime-500 text-slate-950 hover:bg-lime-600 hover:shadow-lg hover:shadow-lime-500/20 font-extrabold gap-2 h-11 rounded-2xl text-sm"
                      >
                        {submitDealerLead.isPending ? (
                          <><Loader2 className="h-4 w-4 animate-spin" /> Requesting...</>
                        ) : (
                          <><Send className="h-4 w-4" /> Get Started</>
                        )}
                      </Button>
                    </form>
                  ) : (
                    <div className="mt-5 p-5 rounded-2xl bg-emerald-50 dark:bg-emerald-900/10 border border-emerald-200 dark:border-emerald-900/30">
                      <div className="flex items-center gap-3">
                        <CheckCircle className="h-6 w-6 text-emerald-500 shrink-0" />
                        <div>
                          <div className="font-extrabold text-lg text-slate-900 dark:text-white">Thank you!</div>
                          <div className="text-sm text-slate-600 dark:text-slate-400 mt-1">We&apos;ve received your request and will be in touch soon.</div>
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="mt-4 text-center">
                    <Link
                      to="/auth/dealer-signin"
                      className="text-sm font-bold text-red-600 dark:text-red-400 hover:text-red-700 dark:hover:text-red-300 transition-colors"
                    >
                      Signup &rarr;
                    </Link>
                  </div>
                </CardContent>
              </Card>
            </div>
          </section>
        )}

        {/* ===== FUNDRAISING / INVESTOR SECTION ===== */}
        {settings?.fundraisingEnabled && (
        <section
          id="fundraising"
          className="relative w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-16 lg:py-20 bg-slate-50 dark:bg-slate-950 border-y border-slate-200 dark:border-slate-800"
        >
          <div className="max-w-5xl mx-auto">
            <div className="text-center mb-12">
              <Badge variant="secondary" className="gap-2 px-4 py-1.5 mb-4">
                <Sparkles className="h-3 w-3" />
                Investment Opportunity
              </Badge>
              <h2 className="text-4xl lg:text-5xl font-black text-slate-900 dark:text-white">
                Partner with 101 Drivers
              </h2>
              <p className="text-lg text-slate-600 dark:text-slate-400 mt-4 max-w-2xl mx-auto">
                Support, sponsor, or invest in the future of California vehicle delivery.
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
              {settings?.investorDeckUrl && (
                <Card className="rounded-3xl border-slate-200 dark:border-slate-800 hover:shadow-xl transition-shadow">
                  <CardContent className="p-8">
                    <div className="flex items-start gap-4">
                      <div className="w-14 h-14 rounded-2xl bg-lime-500/15 flex items-center justify-center">
                        <FileText className="h-7 w-7 text-lime-500" />
                      </div>
                      <div className="flex-1">
                        <h3 className="text-2xl font-black text-slate-900 dark:text-white">
                          {settings?.investorDeckTitle || 'Investor Deck'}
                        </h3>
                        <p className="text-slate-600 dark:text-slate-400 mt-2">
                          Download our pitch deck to learn about our business model, traction, and investment opportunity.
                        </p>
                        <Button
                          onClick={() => window.open(settings.investorDeckUrl!, '_blank')}
                          className="mt-4 bg-lime-500 text-slate-950 hover:bg-lime-600 font-extrabold gap-2"
                        >
                          <Download className="h-4 w-4" />
                          Download Deck
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              )}

              {settings?.investorLeadEnabled && (
                <Card className="rounded-3xl border-slate-200 dark:border-slate-800 hover:shadow-xl transition-shadow">
                  <CardContent className="p-8">
                    <h3 className="text-2xl font-black text-slate-900 dark:text-white">
                      {settings?.investorLeadCtaTitle || 'Request Investor Deck'}
                    </h3>
                    <p className="text-slate-600 dark:text-slate-400 mt-2">
                      {settings?.investorLeadCtaDescription || 'Interested in partnering? Get in touch.'}
                    </p>
                    
                    {!investorLeadSuccess ? (
                      <form onSubmit={handleInvestorLeadSubmit} className="mt-6 space-y-4">
                        <div className="space-y-2">
                          <Label htmlFor="investorName" className="text-xs font-bold">Name *</Label>
                          <Input
                            id="investorName"
                            value={investorLeadForm.name}
                            onChange={(e) => setInvestorLeadForm({ ...investorLeadForm, name: e.target.value })}
                            placeholder="Jane Doe"
                            className="h-12 rounded-2xl"
                            required
                          />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="investorEmail" className="text-xs font-bold">Email *</Label>
                          <Input
                            id="investorEmail"
                            type="email"
                            value={investorLeadForm.email}
                            onChange={(e) => setInvestorLeadForm({ ...investorLeadForm, email: e.target.value })}
                            placeholder="jane@example.com"
                            className="h-12 rounded-2xl"
                            required
                          />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="investorMessage" className="text-xs font-bold">Message</Label>
                          <Textarea
                            id="investorMessage"
                            value={investorLeadForm.message}
                            onChange={(e) => setInvestorLeadForm({ ...investorLeadForm, message: e.target.value })}
                            placeholder="Tell us about your interest..."
                            className="rounded-2xl min-h-[80px]"
                          />
                        </div>
                        <Button
                          type="submit"
                          disabled={submitInvestorLead.isPending}
                          className="w-full bg-slate-900 dark:bg-white text-white dark:text-slate-950 font-extrabold gap-2"
                        >
                          {submitInvestorLead.isPending ? (
                            <><Loader2 className="h-4 w-4 animate-spin" /> Requesting...</>
                          ) : (
                            <><Send className="h-4 w-4" /> Request</>
                          )}
                        </Button>
                      </form>
                    ) : (
                      <div className="mt-6 p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-900/10 border border-emerald-200 dark:border-emerald-900/30">
                        <div className="flex items-center gap-3">
                          <CheckCircle className="h-5 w-5 text-emerald-500" />
                          <div>
                            <div className="font-extrabold text-slate-900 dark:text-white">Thank you!</div>
                            <div className="text-sm text-slate-600 dark:text-slate-400">We&apos;ll be in touch soon.</div>
                          </div>
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>
              )}
            </div>
          </div>
        </section>
        )}

      </main>

      <Footer />
    </div>
  );
}
