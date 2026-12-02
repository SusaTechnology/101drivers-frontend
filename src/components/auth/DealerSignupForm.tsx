//@ts-nocheck
import React, { useState, useEffect, useRef } from "react";
import { Link } from "@tanstack/react-router";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useJsApiLoader } from "@react-google-maps/api";
import { safeLocalStorage } from "@/lib/safeStorage";
import { GOOGLE_MAPS_LIBRARIES, GOOGLE_MAPS_SCRIPT_ID } from '@/lib/google-maps-config';
import {
  isKnownOutOfServiceState,
  outOfServiceStateBlockMessage,
  outOfServiceStateHelper,
  serviceStateListLabel,
} from "@/lib/serviceStates";
import {
  Store,
  Verified,
  MapPin,
  Search,
  ArrowRight,
  User as Person,
  Phone,
  Mail,
  Lock,
  Clock,
  Home,
  LogIn as LoginIcon,
  X,
  Info,
  Settings,
  Headset as SupportAgent,
  Badge,
  Sparkles as AutoFixHigh,
  MapPin as Place,
  ArrowRight as ArrowForward,
  CheckCircle,
  Building,
  UserCircle,
  Globe,
  Check,
  Eye,
  EyeOff,
  AlertCircle,
  Camera,
  KeyRound,
  FileText,
  CreditCard,
  Shield,
  ClipboardCheck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useDataMutation } from "@/lib/tanstack/dataQuery";
import PolicySheet from "@/components/shared/PolicySheet";
import { ReferralCodeInput } from "@/components/shared/ReferralCodeInput";

// Props
interface DealerSignupFormProps {
  isLoaded?: boolean;
  embedded?: boolean;
}

// Form schemas - Updated to include placeId
const dealerSignupSchema = z
  .object({
    // Hidden field for placeId
    placeId: z.string().optional(),
    
    // Contact fields - Contact Person is now the primary account holder
    contactName: z.string().min(1, "Contact name is required"),
    contactEmail: z.string().min(1, "Email is required").email("Please enter a valid email address"),
    contactPhone: z.string().min(1, "Mobile number is required").regex(/^\d{10}$/, "Phone number must be exactly 10 digits"),
    
    // Account fields
    password: z
      .string()
      .min(8, "Password must be at least 8 characters")
      .regex(/[A-Z]/, "Password must contain at least one uppercase letter")
      .regex(/[a-z]/, "Password must contain at least one lowercase letter")
      .regex(/[0-9]/, "Password must contain at least one number")
      .regex(
        /[^A-Za-z0-9]/,
        "Password must contain at least one special character",
      ),
    confirmPassword: z.string().min(1, "Please confirm your password"),
    
    // Business primary contact info (fullName, phone) - businessEmail is optional
    fullName: z.string().min(1, "Business contact full name is required"),
    businessEmail: z.string().email("invalid business email").optional().or(z.literal("")), // Optional - only if found from directory
    businessPhone: z.string().min(1, "Business phone is required").regex(/^\d{10}$/, "Business phone must be exactly 10 digits"),

    // Optional unit / suite / pickup-access notes for the selected business
    pickupNotes: z.string().max(300).optional().or(z.literal("")),

    // Terms
    acceptTerms: z.boolean().refine((val) => val === true, {
      message: "You must accept the terms and conditions",
    }),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "Passwords don't match",
    path: ["confirmPassword"],
  });

type DealerSignupFormData = z.infer<typeof dealerSignupSchema>;

// localStorage key for persisting signup draft
const DEALER_SIGNUP_DRAFT_KEY = "dealerSignupDraft";

// ─── Signup error classifier ──────────────────────────────────────────
// The backend's signupBusinessCustomer endpoint throws BadRequestException
// with specific message strings for the two pre-flight uniqueness checks
// (email + businessPlaceId). We classify them here so all three signup
// mutations (send-OTP, verify-OTP, resend-code) can route them to the right
// UI affordance:
//   - "email-exists"      → toast with "Log In" action button
//   - "business-exists"   → toast with "Contact support" guidance + clear
//                           the selected business so the dealer is forced
//                           to pick a different one (the previous selection
//                           is what caused the conflict)
//   - anything else       → generic error toast
//
// Pre-flight checks run BEFORE the OTP-send step, so the dealer hits these
// errors on the very first "Send code" click — no OTP is sent, no User row
// is created. But the same classifier also covers the rare race where a
// business was registered between the OTP-send and the verify-OTP step.
type SignupErrorKind = "email-exists" | "business-exists" | "other";

function classifySignupError(message: string): SignupErrorKind {
  const lower = message.toLowerCase();
  // Email-already-exists — message is "Email already exists" (from
  // AuthService.ensureEmailDoesNotExist). Match the same phrases the
  // previous version matched, for backwards compat.
  if (
    lower.includes("email") &&
    (lower.includes("already") ||
      lower.includes("exists") ||
      lower.includes("registered"))
  ) {
    return "email-exists";
  }
  // Business-already-registered — message is "This business is already
  // registered. If you are the owner, contact support to claim this
  // account." (from AuthService.ensureBusinessPlaceIdDoesNotExist).
  // Match on "business" + "registered" / "already" / "claim".
  if (
    lower.includes("business") &&
    (lower.includes("already") ||
      lower.includes("registered") ||
      lower.includes("claim"))
  ) {
    return "business-exists";
  }
  // Also recognize the backend's older CustomerPolicyService message
  // ("businessPlaceId already exists") just in case it ever leaks through
  // (e.g. via a different code path that doesn't go through the pre-check).
  if (lower.includes("businessplaceid") && lower.includes("already")) {
    return "business-exists";
  }
  return "other";
}

interface Business {
  id?: string;
  name: string;
  address: string;
  phone: string;
  website: string;
  city?: string;
  state?: string;
  /** Full state name from Google (long_name), e.g. "California" — for human-readable messages. */
  stateName?: string;
  type?: string;
  placeId: string;
}

interface DealerSignupPayload {
  email: string;
  password: string;
  fullName: string;
  phone: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  businessName: string;
  businessPlaceId: string;
  businessAddress: string;
  businessPhone: string;
  businessWebsite: string;
  /** Optional unit / suite / pickup-access notes (persisted on Customer). */
  pickupNotes?: string;
  referralCode?: string;
}

interface DealerSignupPayloadWithOtp extends DealerSignupPayload {
  verificationToken: string;
}

export function DealerSignupForm({ isLoaded: isLoadedProp, embedded = false }: DealerSignupFormProps) {
  const [selectedBusiness, setSelectedBusiness] = useState<Business | null>(null);
  const [showSearchResults, setShowSearchResults] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [isSearching, setIsSearching] = useState(false);
  const [predictions, setPredictions] = useState<google.maps.places.AutocompletePrediction[]>([]);
  const [debouncedSearch, setDebouncedSearch] = useState("");

  // Referral code (validated by ReferralCodeInput via /api/referrals/public/resolve/:code).
  // Null when empty/invalid/paused. Non-null only when the resolve endpoint returns
  // found=true + programActive=true. Conditionally spread into the submit payload.
  const [referralCode, setReferralCode] = useState<string | null>(null);
  
  // OTP flow states
  const [otpSent, setOtpSent] = useState(false);
  const [otpValue, setOtpValue] = useState("");
  const [otpVerified, setOtpVerified] = useState(false);
  const [otpAttempted, setOtpAttempted] = useState(false);
  // Verification code lives in a dialog (not an inline field): it opens
  // automatically on every "Send Code" click and via the ?otp= email-link
  // restore path. Closable (X / Esc / overlay click) — everything the dealer
  // typed is preserved and the submit button reopens it.
  const [otpDialogOpen, setOtpDialogOpen] = useState(false);
  const [pendingSignupData, setPendingSignupData] = useState<DealerSignupPayload | null>(null);
  const [registrationComplete, setRegistrationComplete] = useState(false);
  // Request reference shown on the success panel (stored in localStorage so
  // a phone call to support can be matched to a signup).
  const [signupReference, setSignupReference] = useState<string | null>(null);
  // The verified account email — drives the "confirmation email sent to …" line.
  const [submittedEmail, setSubmittedEmail] = useState<string | null>(null);
  
  // Password visibility states
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  
  // Phone display states for formatting
  const [businessPhoneDisplay, setBusinessPhoneDisplay] = useState("");
  const [contactPhoneDisplay, setContactPhoneDisplay] = useState("");

  // ── Service-area guard (src/lib/serviceStates.ts) ────────────────────────
  // When the selected business sits outside the service area: red border on
  // the business-search field until the dealer focuses it again (product
  // spec), while the address helper + submit block stay until a valid
  // business is picked. The warning itself is DERIVED from selectedBusiness,
  // so picking/clearing a business updates every surface at once.
  const [searchFieldFlagged, setSearchFieldFlagged] = useState(false);
  const outOfStateBusiness =
    !!selectedBusiness && isKnownOutOfServiceState(selectedBusiness.state);

  const searchRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Services for Places API
  const [autocompleteService, setAutocompleteService] = useState<google.maps.places.AutocompleteService | null>(null);
  const [placesService, setPlacesService] = useState<google.maps.places.PlacesService | null>(null);

  // Policy sheet (Customer Agreement / Customer Terms / Customer Privacy) —
  // opened inline so the dealer doesn't lose their partially-filled signup form.
  // These are the CUSTOMER versions, distinct from the driver-facing ones.
  const [openPolicySheet, setOpenPolicySheet] = useState<
    "customer-agreement" | "customer-terms" | "customer-privacy" | null
  >(null);

  // Load Google Maps API only if isLoaded is not provided externally
  const internalLoader = useJsApiLoader({
    id: GOOGLE_MAPS_SCRIPT_ID,
    googleMapsApiKey: import.meta.env.VITE_GOOGLE_MAPS_API_KEY,
    libraries: GOOGLE_MAPS_LIBRARIES,
  });

  const isLoaded = isLoadedProp !== undefined ? isLoadedProp : internalLoader.isLoaded;

  // Initialize services when API loads
  useEffect(() => {
    if (!isLoaded) return;
    setAutocompleteService(new google.maps.places.AutocompleteService());
    const dummyDiv = document.createElement('div');
    setPlacesService(new google.maps.places.PlacesService(dummyDiv));
  }, [isLoaded]);

  // Format phone number to US format: (XXX) XXX-XXXX
  const formatPhoneNumber = (value: string): string => {
    // Remove all non-digit characters
    const digits = value.replace(/\D/g, '');
    
    // Limit to 10 digits
    const truncated = digits.slice(0, 10);
    
    // Format based on length
    if (truncated.length === 0) return '';
    if (truncated.length <= 3) return truncated;
    if (truncated.length <= 6) return `(${truncated.slice(0, 3)}) ${truncated.slice(3)}`;
    return `(${truncated.slice(0, 3)}) ${truncated.slice(3, 6)}-${truncated.slice(6)}`;
  };

  // Handle business phone input with formatting
  const handleBusinessPhoneChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const formatted = formatPhoneNumber(e.target.value);
    setBusinessPhoneDisplay(formatted);
    // Store only digits for form submission
    const digits = formatted.replace(/\D/g, '');
    setSignupValue("businessPhone", digits);
  };

  // Handle contact phone input with formatting
  const handleContactPhoneChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const formatted = formatPhoneNumber(e.target.value);
    setContactPhoneDisplay(formatted);
    // Store only digits for form submission
    const digits = formatted.replace(/\D/g, '');
    setSignupValue("contactPhone", digits);
    // Clear error once user has entered 10 digits
    if (digits.length >= 10) {
      clearSignupErrors("contactPhone");
    }
  };

  // Mutation for sending OTP (first step)
  const sendOtpMutation = useDataMutation<
    { message: string },
    DealerSignupPayload
  >({
    apiEndPoint: `${import.meta.env.VITE_API_URL}/api/auth/signup/customer/business/`, // Adjust endpoint as needed
    fetchWithoutRefresh: true,
    publicEndpoint: true, // Skip token refresh on 401 - this is a public endpoint
    onSuccess: (data, variables) => {
      toast.success("Code sent to your email", {
        description: data.message || "Please check your inbox.",
      });
      setOtpSent(true);
      // Present the verification step as a dialog so it's impossible to miss.
      setOtpDialogOpen(true);
      setPendingSignupData(variables); // Store data for second step
      // Reset OTP verification state for the new code
      setOtpVerified(false);
      setOtpAttempted(false);
      setOtpValue("");
    },
    onError: (error) => {
      const errorMessage = error.message || "Please try again later.";
      const kind = classifySignupError(errorMessage);

      if (kind === "email-exists") {
        toast.error("Email already registered", {
          description: "This email is already associated with an account. Please sign in instead.",
          action: {
            label: "Log In",
            onClick: () => { window.location.href = '/auth/dealer-signin'; },
          },
          duration: 8000,
        });
      } else if (kind === "business-exists") {
        // Clear the selected business so the dealer is forced to re-search.
        // The previous selection is what caused the conflict — keeping it
        // selected would just lead to the same error on retry.
        clearBusinessSelection();
        toast.error("Business already registered", {
          description:
            "This business is already registered with 101drivers. If you are the owner, contact support to claim the account. Otherwise, pick a different business from the directory.",
          duration: 10000,
        });
      } else {
        toast.error("Failed to send code", {
          description: errorMessage,
        });
      }
    },
    successMessage: "Code sent successfully",
    errorMessage: "Failed to send code",
  });

  // Mutation for verifying OTP and final registration (second step)
  const verifyOtpMutation = useDataMutation<
    { message: string },
    DealerSignupPayloadWithOtp
  >({
    apiEndPoint: `${import.meta.env.VITE_API_URL}/api/auth/signup/customer/business`, // Adjust endpoint as needed
    fetchWithoutRefresh: true,
    publicEndpoint: true, // Skip token refresh on 401 - this is a public endpoint
    onSuccess: (data, variables) => {
      toast.success("Sign-up submitted successfully!", {
        description: "Your account is pending admin approval.",
      });
      // Clear draft from localStorage
      safeLocalStorage.remove(DEALER_SIGNUP_DRAFT_KEY);
      // Store dealer info in localStorage (excluding password)
      const { password, ...safeData } = variables;
      safeLocalStorage.set("dealerSignupData", JSON.stringify(safeData));
      // Mint the request reference shown on the success panel.
      const reference = `REQ-${Date.now().toString(36).toUpperCase()}`;
      safeLocalStorage.set("dealerSignupRef", reference);
      setSignupReference(reference);
      setSubmittedEmail(variables.email);
      setRegistrationComplete(true);
    },
    onError: (error) => {
      const errorMessage = error.message || "Invalid code or server error.";
      const kind = classifySignupError(errorMessage);

      if (kind === "email-exists") {
        toast.error("Email already registered", {
          description: "This email is already associated with an account. Please sign in instead.",
          action: {
            label: "Log In",
            onClick: () => { window.location.href = '/auth/dealer-signin'; },
          },
          duration: 8000,
        });
      } else if (kind === "business-exists") {
        // Rare race: business was registered between OTP-send and verify-OTP.
        // Reset back to the business-search step so the dealer can re-pick.
        clearBusinessSelection();
        setOtpSent(false);
        setOtpValue("");
        setOtpVerified(false);
        setOtpAttempted(false);
        toast.error("Business already registered", {
          description:
            "This business was just registered by someone else. If you are the owner, contact support to claim the account. Otherwise, pick a different business.",
          duration: 10000,
        });
      } else {
        toast.error("Verification failed", {
          description: errorMessage,
        });
      }
    },
    successMessage: "Signup submitted successfully",
    errorMessage: "Failed to submit signup",
  });

  // Mutation for resending code
  const resendCodeMutation = useDataMutation<
    { message: string },
    DealerSignupPayload
  >({
    apiEndPoint: `${import.meta.env.VITE_API_URL}/api/auth/signup/customer/business/`, // Same endpoint as send
    fetchWithoutRefresh: true,
    publicEndpoint: true,
    onSuccess: (data) => {
      toast.success("Code resent successfully", {
        description: "Check your email for the new verification code.",
      });
      // Reset OTP verification state for the new code
      setOtpVerified(false);
      setOtpAttempted(false);
      setOtpValue("");
    },
    onError: (error) => {
      const errorMessage = error.message || "Please try again later.";
      const kind = classifySignupError(errorMessage);

      if (kind === "email-exists") {
        toast.error("Email already registered", {
          description: "This email is already associated with an account. Please sign in instead.",
          action: {
            label: "Log In",
            onClick: () => { window.location.href = '/auth/dealer-signin'; },
          },
          duration: 8000,
        });
      } else if (kind === "business-exists") {
        clearBusinessSelection();
        toast.error("Business already registered", {
          description:
            "This business is already registered with 101drivers. If you are the owner, contact support to claim the account. Otherwise, pick a different business from the directory.",
          duration: 10000,
        });
      } else {
        toast.error("Failed to resend code", {
          description: errorMessage,
        });
      }
    },
    successMessage: "Code resent successfully",
    errorMessage: "Failed to resend code",
  });

  // Mutation for live OTP verification (does NOT consume the token).
  // Fires automatically when the user types the 6th digit.
  const verifyOtpCheckMutation = useDataMutation<
    { verified: boolean },
    { email: string; verificationToken: string }
  >({
    apiEndPoint: `${import.meta.env.VITE_API_URL}/api/auth/verify-otp`,
    fetchWithoutRefresh: true,
    publicEndpoint: true,
    onSuccessInvalidate: false,
    onSuccess: (data, variables) => {
      // Only apply the result if the user hasn't changed the code while
      // the request was in flight.
      if (variables.verificationToken === otpValueRef.current) {
        setOtpVerified(data.verified);
        setOtpAttempted(true);
      }
    },
    onError: () => {
      setOtpVerified(false);
      setOtpAttempted(true);
    },
  });

  // Ref to track the latest otpValue inside mutation callbacks without
  // re-creating the mutation on every keystroke.
  const otpValueRef = useRef(otpValue);
  useEffect(() => {
    otpValueRef.current = otpValue;
  }, [otpValue]);

  // Auto-verify: when the user has typed exactly 6 digits, fire the
  // check endpoint. Reset state when they edit below 6.
  useEffect(() => {
    if (!otpSent) return;
    if (otpValue.length === 6) {
      if (!verifyOtpCheckMutation.isPending) {
        verifyOtpCheckMutation.mutate({
          email: pendingSignupData?.email ?? "",
          verificationToken: otpValue,
        });
      }
    } else {
      // User is still typing — reset verification state
      if (otpVerified || otpAttempted) {
        setOtpVerified(false);
        setOtpAttempted(false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [otpValue, otpSent]);

  // Registration complete → close the OTP dialog so the success panel
  // (which replaces the form) is fully visible.
  useEffect(() => {
    if (registrationComplete) {
      setOtpDialogOpen(false);
      // The success panel replaces the whole form — jump to the top so the
      // confirmation is the first thing visible, not buried mid-scroll.
      window.scrollTo({ top: 0, behavior: "auto" });
    }
  }, [registrationComplete]);

  const {
    register: registerSignup,
    handleSubmit: handleSignupSubmit,
    formState: { errors: signupErrors },
    reset: resetSignupForm,
    setValue: setSignupValue,
    watch,
    trigger,
    clearErrors: clearSignupErrors,
  } = useForm<DealerSignupFormData>({
    resolver: zodResolver(dealerSignupSchema),
    mode: "onBlur",
    reValidateMode: "onChange",
    defaultValues: {
      placeId: "",
      contactName: "",
      contactEmail: "",
      contactPhone: "",
      password: "",
      confirmPassword: "",
      fullName: "",
      businessEmail: "",
      businessPhone: "",
      pickupNotes: "",
      acceptTerms: false,
    },
  });

  // Debounce search
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery);
    }, 300);

    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Fetch predictions when debounced search changes
  useEffect(() => {
    if (!autocompleteService || debouncedSearch.length < 2) {
      setPredictions([]);
      setShowSearchResults(false);
      setIsSearching(false);
      return;
    }

    if (selectedBusiness && debouncedSearch === selectedBusiness.name) {
      setPredictions([]);
      setShowSearchResults(false);
      setIsSearching(false);
      return;
    }

    setIsSearching(true);
    setShowSearchResults(true);

    const request: google.maps.places.AutocompletionRequest = {
      input: debouncedSearch,
      types: ['establishment'],
      componentRestrictions: { country: 'us' },
    };

    autocompleteService.getPlacePredictions(request, (predictions, status) => {
      setIsSearching(false);
      if (status === google.maps.places.PlacesServiceStatus.OK && predictions) {
        setPredictions(predictions);
      } else {
        setPredictions([]);
      }
    });
  }, [autocompleteService, debouncedSearch]);

  // Check for OTP in URL and restore draft from localStorage
  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const urlOtp = urlParams.get('otp');
    
    if (urlOtp) {
      const draftStr = safeLocalStorage.get(DEALER_SIGNUP_DRAFT_KEY);
      if (draftStr) {
        try {
          const draft = JSON.parse(draftStr);
          if (draft.formData && draft.selectedBusiness) {
            // Restore form data
            resetSignupForm(draft.formData, { keepDefaultValues: false });
            // Restore selected business (re-arm the service-area red border
            // when the restored business is outside the service area)
            setSelectedBusiness(draft.selectedBusiness);
            setSearchQuery(draft.selectedBusiness.name);
            setSearchFieldFlagged(
              isKnownOutOfServiceState(draft.selectedBusiness.state)
            );
            // Set OTP and show verification step
            // Digits only, hard-capped at 6 — the URL value must obey the
            // same rules as typed input.
            setOtpValue(urlOtp.replace(/\D/g, "").slice(0, 6));
            setOtpSent(true);
            // Arrived from an email link — open the dialog with the code prefilled.
            setOtpDialogOpen(true);
            console.log("Draft restored from localStorage for OTP verification");
          }
        } catch (e) {
          console.error("Failed to parse draft", e);
        }
      } else {
        // No draft found - user might have cleared storage or link expired
        toast.error("Session expired", {
          description: "Please start a new registration.",
        });
      }
    }
  }, [resetSignupForm]);

  // Close results when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        searchRef.current &&
        !searchRef.current.contains(event.target as Node) &&
        inputRef.current &&
        !inputRef.current.contains(event.target as Node)
      ) {
        setShowSearchResults(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const handlePredictionSelect = (prediction: google.maps.places.AutocompletePrediction) => {
    if (!placesService) return;
    
    placesService.getDetails(
      {
        placeId: prediction.place_id,
        fields: ['name', 'formatted_address', 'formatted_phone_number', 'international_phone_number', 'website', 'address_components'],
      },
      (place, status) => {
        if (status === google.maps.places.PlacesServiceStatus.OK && place) {
          // Extract the state (administrative_area_level_1) so the
          // service-area guard (src/lib/serviceStates.ts) can warn/block
          // businesses outside the service area.
          const stateComponent = (place.address_components || []).find(
            (c) => c.types.includes("administrative_area_level_1")
          );
          const business: Business = {
            name: place.name || prediction.structured_formatting.main_text || '',
            address: place.formatted_address || '',
            phone: place.formatted_phone_number || place.international_phone_number || '',
            website: place.website || '',
            placeId: prediction.place_id,
            state: stateComponent?.short_name || undefined,
            stateName: stateComponent?.long_name || undefined,
          };

          setSelectedBusiness(business);
          setShowSearchResults(false);
          setPredictions([]); 
          setSearchQuery(business.name);
          
          // Auto-fill business fields
          setSignupValue("placeId", business.placeId);
          setSignupValue("fullName", business.name);
          
          // Format and set business phone
          const formattedPhone = formatPhoneNumber(business.phone);
          setBusinessPhoneDisplay(formattedPhone);
          setSignupValue("businessPhone", business.phone.replace(/\D/g, ''));
          
          // Service-area guard: flag the search field when the picked
          // business is outside the service area (red border until focus;
          // the address helper + submit block derive from the state).
          setSearchFieldFlagged(isKnownOutOfServiceState(business.state));

          toast.success(`Selected: ${business.name}`, {
            description: "Business details auto-filled",
          });
        } else {
          toast.error("Could not fetch business details. Please try again.");
        }
      }
    );
  };

  const clearBusinessSelection = () => {
    setSelectedBusiness(null);
    setSearchFieldFlagged(false);
    setSearchQuery("");
    setSignupValue("placeId", "");
    setSignupValue("fullName", "");
    setSignupValue("businessEmail", "");
    setSignupValue("businessPhone", "");
    setSignupValue("pickupNotes", "");
    setBusinessPhoneDisplay("");
    setPredictions([]);
  };

  const onSignupSubmit = async (data: DealerSignupFormData) => {
    if (!selectedBusiness) {
      toast.error("Please select your business from the directory first");
      return;
    }

    // Service-area guard — hard block outside the service area. The submit
    // button is disabled for this case; this check is the safety net for
    // implicit submissions (e.g. pressing Enter inside a form field).
    if (isKnownOutOfServiceState(selectedBusiness.state)) {
      toast.error(outOfServiceStateBlockMessage());
      setSearchFieldFlagged(true);
      return;
    }

    if (!data.acceptTerms) {
      toast.error("Please accept the terms and conditions");
      return;
    }

    // Prepare base payload - contactEmail is the primary account email
    const basePayload: DealerSignupPayload = {
      email: data.contactEmail, // Contact email is now the primary account email
      password: data.password,
      fullName: data.fullName,
      businessPhone: data.businessPhone,
      contactName: data.contactName,
      contactEmail: data.contactEmail,
      contactPhone: data.contactPhone,
      businessName: selectedBusiness.name,
      businessPlaceId: selectedBusiness.placeId,
      businessAddress: selectedBusiness.address,
      businessWebsite: selectedBusiness.website || "",
      ...(data.pickupNotes?.trim()
        ? { pickupNotes: data.pickupNotes.trim() }
        : {}),
      ...(referralCode ? { referralCode } : {}),
    };

    if (!otpSent) {
      // Step 1: Send OTP
      // Save draft to localStorage so user can resume via email link
      const draft = {
        formData: data,
        selectedBusiness: selectedBusiness,
      };
      safeLocalStorage.set(DEALER_SIGNUP_DRAFT_KEY, JSON.stringify(draft));
      sendOtpMutation.mutate(basePayload);
    } else {
      // Step 2: Verify OTP and complete registration
      // The OTP has already been live-verified via the /api/auth/verify-otp
      // endpoint (otpVerified === true). The button is disabled until that
      // succeeds, so if we reach here the code is valid.
      if (!otpVerified) {
        toast.error("Please enter a valid verification code");
        return;
      }
      const payloadWithOtp: DealerSignupPayloadWithOtp = {
        ...basePayload,
        verificationToken: otpValue,
      };
      verifyOtpMutation.mutate(payloadWithOtp);
    }
  };

  // Watch acceptTerms for validation feedback
  const acceptTerms = watch("acceptTerms");
  const watchPassword = watch("password");
  const watchConfirmPassword = watch("confirmPassword");
  const watchContactName = watch("contactName");
  const watchContactEmail = watch("contactEmail");
  const watchContactPhone = watch("contactPhone");

  // Password validation checks
  const passwordChecks = {
    minLength: (watchPassword?.length || 0) >= 8,
    hasUppercase: /[A-Z]/.test(watchPassword || ''),
    hasLowercase: /[a-z]/.test(watchPassword || ''),
    hasNumber: /[0-9]/.test(watchPassword || ''),
    hasSpecial: /[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]/.test(watchPassword || ''),
    hasMatch: watchPassword && watchConfirmPassword && watchPassword === watchConfirmPassword,
    allValid: false, // Will be calculated below
  };
  passwordChecks.allValid = passwordChecks.minLength && passwordChecks.hasUppercase && passwordChecks.hasLowercase && passwordChecks.hasNumber && passwordChecks.hasSpecial && passwordChecks.hasMatch;

  // Determine if any mutation is pending
  const isPending = sendOtpMutation.isPending || verifyOtpMutation.isPending || resendCodeMutation.isPending;
  return (
    <div className={embedded ? "w-full" : "w-full max-w-[1100px] mx-auto px-6 lg:px-8 py-10 lg:py-14"}>
      {/* Title Section — skip when embedded (landing page has its own intro)
          and on the success screen (the confirmation replaces it entirely) */}
      {!embedded && !registrationComplete && <section className="flex flex-col gap-6 mb-2">
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-primary/10 border border-primary/25 text-slate-800 dark:text-slate-200 text-xs font-extrabold">
              <Store className="w-3 h-3 text-primary" />
              Business Signup
            </div>
            <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-slate-100 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-extrabold">
              <Verified className="w-3 h-3 text-primary" />
              Pending approval
            </div>
          </div>

          <h1 className={embedded ? "text-2xl lg:text-3xl font-black text-slate-900 dark:text-white" : "text-3xl lg:text-4xl font-black text-slate-900 dark:text-white"}>
            Create your account
          </h1>
          <p className="text-slate-600 dark:text-slate-400 text-lg max-w-2xl">
            Need drivers for vehicle delivery?{" "}
            <span className="font-extrabold">
              Pick your company from our directory
            </span>{" "}
            —it auto-fills everything. Add a contact person. Submitted?{" "}
            <span className="font-extrabold">Stays Pending Approval</span>{" "}
            till an admin approves.
          </p>
        </div>
      </section>}

      {/* ===== QUICK STEPS — skip when embedded / on the success screen ===== */}
      {!embedded && !registrationComplete && <section className="mt-6 mb-2">
        <div className="flex items-center gap-2 mb-4">
          <ClipboardCheck className="h-4 w-4 text-[#00C853]" />
          <span className="text-[11px] font-black uppercase tracking-widest text-[#00C853]">Quick Steps</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {[
            { title: "Get quote", desc: "Pickup/drop-off (CA only). See route + price.", icon: MapPin },
            { title: "Add info", desc: "Vehicle details, schedule, contacts.", icon: Settings },
            { title: "Track live & pay", desc: "Real-time vehicle tracking for all, secure payment, proof delivered.", icon: Shield },
          ].map((step, i) => {
            const Icon = step.icon;
            return (
              <div
                key={i}
                className="flex items-start gap-3 p-3 rounded-xl bg-[#F5F5F5] dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800"
              >
                <div className="w-8 h-8 rounded-lg bg-white dark:bg-slate-800 flex items-center justify-center shrink-0">
                  <Icon className="h-4 w-4 text-[#00C853]" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-extrabold text-sm text-slate-900 dark:text-white">{step.title}</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">{step.desc}</p>
                </div>
              </div>
            );
          })}
        </div>
      </section>}

      {!registrationComplete ? (
        <section className={embedded ? "grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start" : "mt-8 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start"}>
          {/* Left: Directory search + autofill */}
          <div className="lg:col-span-7">
            <Card className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-8 hover-lift">
              <CardHeader className="p-0">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="text-[11px] font-black uppercase tracking-widest text-slate-400">
                      Step 1
                    </p>
                    <CardTitle className="text-2xl font-black text-slate-900 dark:text-white mt-2">
                      Pick your company
                    </CardTitle>
                    <CardDescription className="text-sm text-slate-600 dark:text-slate-400 mt-2">
                      Directory search (Google Places). Name, phone, address
                      &amp; website stay locked for accuracy — add unit / suite
                      / pickup notes below.
                    </CardDescription>
                  </div>

                  <span className="hidden sm:inline-flex items-center gap-2 px-3 py-2 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 text-[11px] font-black uppercase tracking-widest text-slate-600 dark:text-slate-300">
                    <Place className="w-3 h-3 text-primary" />
                    Directory
                  </span>
                </div>
              </CardHeader>

              <CardContent className="p-0 mt-8 space-y-4">
                {/* Directory Search */}
                <div className="group relative" ref={searchRef}>
                  <Label
                    htmlFor="businessSearch"
                    className="text-xs font-black uppercase tracking-widest text-slate-500"
                  >
                    Business search
                  </Label>
                  <div className="mt-2 relative">
                    <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 group-focus-within:text-primary transition-colors" />
                    <Input
                      id="businessSearch"
                      ref={inputRef}
                      value={searchQuery}
                      onChange={(e) => {
                        setSearchQuery(e.target.value);
                        if (
                          selectedBusiness &&
                          e.target.value !== selectedBusiness.name
                        ) {
                          clearBusinessSelection();
                        }
                      }}
                      onFocus={() => {
                        // Product spec: the service-area red border clears on
                        // focus — the address helper + submit block stay
                        // until a valid business is picked.
                        setSearchFieldFlagged(false);
                        if (predictions.length > 0) {
                          setShowSearchResults(true);
                        }
                      }}
                      className={cn(
                        "w-full h-14 pl-12 pr-4 rounded-2xl border dark:bg-slate-800/40 input-focus-ring text-sm",
                        searchFieldFlagged
                          ? "border-red-500 dark:border-red-500"
                          : "border-slate-200 dark:border-slate-700"
                      )}
                      placeholder="Search: Your company name here…"
                      autoComplete="off"
                      disabled={!isLoaded}
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={clearBusinessSelection}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  {/* Search results dropdown */}
                  {showSearchResults && (
                    <div className="absolute z-50 w-full mt-2 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl overflow-hidden">
                      {isSearching ? (
                        <div className="p-4 text-center">
                          <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-primary mx-auto"></div>
                          <p className="text-sm text-slate-500 mt-2">
                            Searching businesses...
                          </p>
                        </div>
                      ) : predictions.length > 0 ? (
                        <>
                          <div className="p-3 border-b border-slate-100 dark:border-slate-800">
                            <div className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                              Matching Businesses ({predictions.length})
                            </div>
                          </div>
                          <div className="max-h-64 overflow-y-auto">
                            {predictions.map((prediction) => (
                              <button
                                key={prediction.place_id}
                                type="button"
                                className="w-full text-left px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800 transition flex items-start justify-between gap-4 border-b border-slate-100 dark:border-slate-800 last:border-0"
                                onClick={() => handlePredictionSelect(prediction)}
                              >
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-start gap-3">
                                    <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center flex-shrink-0">
                                      <Building className="w-5 h-5 text-primary" />
                                    </div>
                                    <div className="flex-1">
                                      <div className="font-bold text-slate-900 dark:text-white truncate">
                                        {prediction.structured_formatting.main_text}
                                      </div>
                                      <div className="text-sm text-slate-600 dark:text-slate-400 mt-1 flex items-center gap-1">
                                        <MapPin className="w-3 h-3" />
                                        {prediction.structured_formatting.secondary_text}
                                      </div>
                                    </div>
                                  </div>
                                </div>
                                <ArrowForward className="w-4 h-4 text-primary flex-shrink-0 mt-2" />
                              </button>
                            ))}
                          </div>
                        </>
                      ) : (
                        <div className="p-6 text-center">
                          <div className="w-12 h-12 rounded-full bg-amber-100 dark:bg-amber-900/20 flex items-center justify-center mx-auto">
                            <Info className="w-6 h-6 text-amber-500" />
                          </div>
                          <p className="font-medium text-slate-900 dark:text-white mt-3">
                            No businesses found
                          </p>
                          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                            Try a different search term — or reach us on{" "}
                            <a
                              href="https://wa.me/14243132168"
                              target="_blank"
                              rel="noreferrer"
                              className="font-bold text-primary hover:underline"
                            >
                              WhatsApp
                            </a>{" "}
                            or{" "}
                            <a
                              href="mailto:support@101drivers.com"
                              className="font-bold text-primary hover:underline"
                            >
                              support@101drivers.com
                            </a>
                          </p>
                        </div>
                      )}
                    </div>
                  )}

                  <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    Powered by Google Places. Select your business to auto-fill.
                  </p>
                </div>

                {/* Auto-filled business details */}
                <div className="mt-6">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-black uppercase tracking-widest text-slate-500">
                      Auto-filled business details
                    </Label>
                    {selectedBusiness && (
                      <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-primary/10 border border-primary/25 text-xs font-bold">
                        <AutoFixHigh className="w-3 h-3 text-primary" />
                        Auto-filled
                      </div>
                    )}
                  </div>

                  <div className="mt-4 space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <Label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                          Name
                        </Label>
                        <div className="relative">
                          <Input
                            value={selectedBusiness?.name || ""}
                            className="h-14 rounded-2xl border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/60 text-sm cursor-not-allowed pr-10"
                            placeholder="Select from directory"
                            disabled
                          />
                          {selectedBusiness && (
                            <div className="absolute right-3 top-1/2 -translate-y-1/2">
                              <CheckCircle className="w-5 h-5 text-green-500" />
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="space-y-2">
                        <Label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                          Phone
                        </Label>
                        <div className="relative">
                          <Input
                            value={selectedBusiness?.phone || ""}
                            className="h-14 rounded-2xl border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/60 text-sm cursor-not-allowed pr-10"
                            placeholder="Auto-filled"
                            disabled
                          />
                          {selectedBusiness && (
                            <div className="absolute right-3 top-1/2 -translate-y-1/2">
                              <CheckCircle className="w-5 h-5 text-green-500" />
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <Label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                        Address
                      </Label>
                      <div className="relative">
                        <Input
                          value={selectedBusiness?.address || ""}
                          className="h-14 rounded-2xl border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/60 text-sm cursor-not-allowed pr-10"
                          placeholder="Auto-filled"
                          disabled
                        />
                        {selectedBusiness && (
                          <div className="absolute right-3 top-1/2 -translate-y-1/2">
                            {outOfStateBusiness ? (
                              <AlertCircle className="w-5 h-5 text-red-500" />
                            ) : (
                              <CheckCircle className="w-5 h-5 text-green-500" />
                            )}
                          </div>
                        )}
                      </div>
                      {/* Service-area helper (src/lib/serviceStates.ts) —
                          non-blocking: the dealer may keep browsing, but the
                          warning stays while the selected business is
                          outside the service area. */}
                      {outOfStateBusiness && (
                        <p className="flex items-start gap-1.5 text-sm font-medium text-red-500 dark:text-red-400">
                          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                          <span>{outOfServiceStateHelper(selectedBusiness?.stateName)}</span>
                        </p>
                      )}
                    </div>

                    <div className="space-y-2">
                      <Label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                        Website (optional)
                      </Label>
                      <div className="relative">
                        <Input
                          value={selectedBusiness?.website || ""}
                          className="h-14 rounded-2xl border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/60 text-sm cursor-not-allowed pr-10"
                          placeholder="Auto-filled"
                          disabled
                        />
                        {selectedBusiness && (
                          <div className="absolute right-3 top-1/2 -translate-y-1/2">
                            <CheckCircle className="w-5 h-5 text-green-500" />
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Unit / suite / pickup notes — the directory listing
                        can't express these ("Unit 150–170", gate codes, dock
                        doors). Optional free text, shown to admins during
                        onboarding. Only relevant once a business is picked. */}
                    {selectedBusiness && (
                      <div className="space-y-2">
                        <Label
                          htmlFor="pickupNotes"
                          className="text-xs font-bold text-slate-700 dark:text-slate-300"
                        >
                          Unit / suite / pickup notes{" "}
                          <span className="text-slate-400">(optional)</span>
                        </Label>
                        <Input
                          id="pickupNotes"
                          {...registerSignup("pickupNotes")}
                          maxLength={300}
                          className="w-full h-14 px-4 rounded-2xl border-slate-200 dark:border-slate-700 dark:bg-slate-800/40 input-focus-ring text-sm"
                          placeholder="e.g. Unit 150–170, gate code, use dock B"
                          disabled={isPending}
                        />
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          Anything our driver should know on site — suite
                          number, gate code, preferred door. Saved with your
                          business details.
                        </p>
                      </div>
                    )}

                    {/* Business Email - Optional, manually entered if available */}
                    <div className="space-y-2">
                      <Label
                        htmlFor="businessEmailDirectory"
                        className="text-xs font-bold text-slate-700 dark:text-slate-300"
                      >
                        Business Email <span className="text-slate-400">(optional)</span>
                      </Label>
                      <div className="relative">
                        <Mail className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                        <Input
                          id="businessEmailDirectory"
                          {...registerSignup("businessEmail")}
                          onChange={(e) => {
                              // Update the field
                              setSignupValue("businessEmail", e.target.value, { shouldValidate: false });
                              // Run Zod validation right away
                              // Clear the error manually if the email is now valid
                              if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.target.value)) {
                                clearSignupErrors("businessEmail");
                              }
                            }}
                          onBlur={() => trigger("businessEmail")}
                          type="email"
                          className="w-full h-14 pl-12 pr-4 rounded-2xl border-slate-200 dark:border-slate-700 dark:bg-slate-800/40 input-focus-ring text-sm"
                          placeholder="business@example.com (if available)"
                          disabled={isPending}
                        />
                      </div>
                      {signupErrors.businessEmail && (
                        <p className="text-sm text-red-500">
                          {signupErrors.businessEmail.message}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
                </CardContent>
              </Card>

                      {/* Support note — skip when embedded */}
              {!embedded && <Card className="mt-6 bg-white/70 dark:bg-slate-900/40 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-7">
                <CardContent className="p-0">
                  <div className="flex gap-3">
                    <SupportAgent className="w-5 h-5 text-primary shrink-0 mt-0.5" />
                    <div>
                      <div className="font-black text-slate-900 dark:text-white">
                        Business not found?
                      </div>
                      <div className="text-sm text-slate-600 dark:text-slate-400 mt-1">
                        Businesses must be selected from a directory. If yours
                        is missing, reach us and we&apos;ll onboard it:
                      </div>
                      <div className="text-sm mt-2 space-y-1">
                        <div>
                          <a
                            href="https://wa.me/14243132168"
                            target="_blank"
                            rel="noreferrer"
                            className="font-bold text-primary hover:underline"
                          >
                            WhatsApp +1 (424) 313-2168
                          </a>
                        </div>
                        <div>
                          <a
                            href="mailto:support@101drivers.com"
                            className="font-bold text-primary hover:underline"
                          >
                            support@101drivers.com
                          </a>
                        </div>
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>}
            </div>

            {/* Right: Contact Details + OTP */}
            <div className="lg:col-span-5">
              <Card className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-8 hover-lift">
                <CardHeader className="p-0">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <p className="text-[11px] font-black uppercase tracking-widest text-slate-400">
                        Step 2
                      </p>
                      <CardTitle className="text-2xl font-black text-slate-900 dark:text-white mt-2">
                        Account & Contact Information
                      </CardTitle>
                      <CardDescription className="text-sm text-slate-600 dark:text-slate-400 mt-2">
                        Required for accounts. After submission, status
                        becomes{" "}
                        <span className="font-extrabold">Pending Approval</span>.
                      </CardDescription>
                    </div>
                    <span className="hidden sm:inline-flex items-center gap-2 px-3 py-2 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 text-[11px] font-black uppercase tracking-widest text-slate-600 dark:text-slate-300">
                      <Badge className="w-3 h-3 text-primary" />
                      Required
                    </span>
                  </div>
                </CardHeader>

                <CardContent className="p-0 mt-8 space-y-5">
                  <form
                    id="dealerSignupForm"
                    onSubmit={handleSignupSubmit(onSignupSubmit)}
                    className="space-y-5"
                  >
                    {/* Hidden field for placeId */}
                    <input type="hidden" {...registerSignup("placeId")} />

                    {/* Your Contact Details */}
                    <div className={cn(
                      "space-y-4 p-4 rounded-2xl border transition-all duration-300",
                      signupErrors.contactName || signupErrors.contactEmail || signupErrors.contactPhone
                        ? "border-red-400 dark:border-red-600 bg-red-50 dark:bg-red-950/20"
                        : "border-transparent"
                    )}>
                      <h4 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
                        <UserCircle className="w-4 h-4" />
                        Your Contact Details
                      </h4>
                      
                      <div className="space-y-2">
                        <Label
                          htmlFor="contactName"
                          className="text-xs font-bold text-slate-700 dark:text-slate-300"
                        >
                          Name<span className="text-red-500">*</span>
                        </Label>
                        <div className="relative">
                          <Person className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                          <Input
                            id="contactName"
                            {...registerSignup("contactName")}
                            className={cn(
                              "w-full h-14 pl-12 pr-4 rounded-2xl border dark:bg-slate-800/40 input-focus-ring text-sm transition-colors",
                              signupErrors.contactName
                                ? "border-red-400 dark:border-red-500"
                                : watchContactName?.trim()
                                  ? "border-green-300 dark:border-green-700"
                                  : "border-slate-200 dark:border-slate-700"
                            )}
                            placeholder="John Doe"
                            disabled={isPending}
                          />
                          {watchContactName?.trim() && !signupErrors.contactName && (
                            <div className="absolute right-3 top-1/2 -translate-y-1/2">
                              <CheckCircle className="w-5 h-5 text-green-500" />
                            </div>
                          )}
                        </div>
                        {signupErrors.contactName && (
                          <p className="text-sm text-red-500 font-medium">
                            {signupErrors.contactName.message}
                          </p>
                        )}
                      </div>

                      <div className="space-y-2">
                        <Label
                          htmlFor="contactEmail"
                          className="text-xs font-bold text-slate-700 dark:text-slate-300"
                        >
                          Email<span className="text-red-500">*</span>
                        </Label>
                        <div className="relative">
                          <Mail className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                          <Input
                            id="contactEmail"
                            {...registerSignup("contactEmail")}
                            type="email"
                            autoComplete="off"
                            value={watchContactEmail ?? ""}
                            onChange={(e) => {
                              // Update the field
                              setSignupValue("contactEmail", e.target.value, { shouldValidate: false });
                              // Run Zod validation right away
                              // Clear the error manually if the email is now valid
                              if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.target.value)) {
                                clearSignupErrors("contactEmail");
                              }
                            }}
                            className={cn(
                              "w-full h-14 pl-12 pr-4 rounded-2xl border dark:bg-slate-800/40 input-focus-ring text-sm transition-colors",
                              signupErrors.contactEmail
                                ? "border-red-400 dark:border-red-500"
                                : watchContactEmail?.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(watchContactEmail)
                                  ? "border-green-300 dark:border-green-700"
                                  : "border-slate-200 dark:border-slate-700"
                            )}
                            onBlur={() => trigger("contactEmail")}
                            placeholder="your@email.com"
                            disabled={isPending}
                          />
                          {watchContactEmail?.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(watchContactEmail) && (
                            
                            <div className="absolute right-3 top-1/2 -translate-y-1/2">
                              <CheckCircle className="w-5 h-5 text-green-500" />
                            </div>
                          )}
                        </div>
                        {signupErrors.contactEmail && (
                          <p className="text-sm text-red-500 font-medium">
                            {signupErrors.contactEmail.message}
                          </p>
                        )}
                      </div>

                      <div className="space-y-2">
                        <Label
                          htmlFor="contactPhone"
                          className="text-xs font-bold text-slate-700 dark:text-slate-300"
                        >
                          Mobile<span className="text-red-500">*</span>
                        </Label>
                        <div className="relative">
                          <Phone className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                          <Input
                            id="contactPhone"
                            name="contactPhone"
                            value={contactPhoneDisplay}
                            onChange={handleContactPhoneChange}
                            onBlur={() => trigger("contactPhone")}
                            type="tel"
                            autoComplete="off"
                            inputMode="tel"
                            maxLength={14}
                            className={cn(
                              "w-full h-14 pl-12 pr-4 rounded-2xl border dark:bg-slate-800/40 input-focus-ring text-sm transition-colors",
                              signupErrors.contactPhone
                                ? "border-red-400 dark:border-red-500"
                                : (watchContactPhone?.replace(/\D/g, '').length || 0) >= 10
                                  ? "border-green-300 dark:border-green-700"
                                  : "border-slate-200 dark:border-slate-700"
                            )}
                            placeholder="(555) 123-4567"
                            disabled={isPending}
                          />
                          {(watchContactPhone?.replace(/\D/g, '').length || 0) >= 10 && (
                            <div className="absolute right-3 top-1/2 -translate-y-1/2">
                              <CheckCircle className="w-5 h-5 text-green-500" />
                            </div>
                          )}
                        </div>
                        {signupErrors.contactPhone && (
                          <p className="text-sm text-red-500 font-medium">
                            {signupErrors.contactPhone.message}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Password */}
                    <div className={cn(
                      "space-y-4 p-4 rounded-2xl border transition-all duration-300",
                      (signupErrors.password || signupErrors.confirmPassword ||
                       (watchPassword && watchConfirmPassword && watchPassword !== watchConfirmPassword))
                        ? "border-red-400 dark:border-red-600 bg-red-50 dark:bg-red-950/20"
                        : "border-transparent"
                    )}>
                      <h4 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
                        <Lock className="w-4 h-4" />
                        Account Password
                      </h4>
                      
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div className="space-y-2">
                          <Label
                            htmlFor="password"
                            className="text-xs font-bold text-slate-700 dark:text-slate-300"
                          >
                            Password<span className="text-red-500">*</span>
                          </Label>
                          <div className="relative">
                            <Lock className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                            <Input
                              id="password"
                              {...registerSignup("password")}
                              type={showPassword ? "text" : "password"}
                              autoComplete="off"
                              className="w-full h-14 pl-12 pr-12 rounded-2xl border-slate-200 dark:border-slate-700 dark:bg-slate-800/40 input-focus-ring text-sm"
                              placeholder="Create password"
                              disabled={isPending}
                            />
                            <button
                              type="button"
                              onClick={() => setShowPassword(!showPassword)}
                              className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 transition"
                            >
                              {showPassword ? (
                                <EyeOff className="w-5 h-5" />
                              ) : (
                                <Eye className="w-5 h-5" />
                              )}
                            </button>
                          </div>
                          {signupErrors.password && (
                            <p className="text-sm text-red-500">
                              {signupErrors.password.message}
                            </p>
                          )}
                        </div>
                        <div className="space-y-2">
                          <Label
                            htmlFor="confirmPassword"
                            className="text-xs font-bold text-slate-700 dark:text-slate-300"
                          >
                            Confirm Password<span className="text-red-500">*</span>
                          </Label>
                          <div className="relative">
                            <Lock className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                            <Input
                              id="confirmPassword"
                              {...registerSignup("confirmPassword")}
                              type={showConfirmPassword ? "text" : "password"}
                              autoComplete="off"
                              className="w-full h-14 pl-12 pr-12 rounded-2xl border-slate-200 dark:border-slate-700 dark:bg-slate-800/40 input-focus-ring text-sm"
                              placeholder="Repeat password"
                              disabled={isPending}
                            />
                            <button
                              type="button"
                              onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                              className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 transition"
                            >
                              {showConfirmPassword ? (
                                <EyeOff className="w-5 h-5" />
                              ) : (
                                <Eye className="w-5 h-5" />
                              )}
                            </button>
                          </div>
                          {signupErrors.confirmPassword && (
                            <p className="text-sm text-red-500">
                              {signupErrors.confirmPassword.message}
                            </p>
                          )}
                        </div>
                      </div>
                      
                      {/* Password Requirements - Below password fields */}
                      <div className="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/50 space-y-2">
                        <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wide">
                          Password Requirements
                        </p>
                        <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
                          <div className="flex items-center gap-2">
                            {passwordChecks.minLength ? (
                              <Check className="w-3.5 h-3.5 text-green-500 flex-shrink-0" />
                            ) : (
                              <div className="w-3.5 h-3.5 rounded-full border border-slate-300 dark:border-slate-600 flex-shrink-0" />
                            )}
                            <span className={`text-xs ${passwordChecks.minLength ? 'text-green-600 dark:text-green-400 font-medium' : 'text-slate-500 dark:text-slate-400'}`}>
                              8+ characters
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            {passwordChecks.hasUppercase ? (
                              <Check className="w-3.5 h-3.5 text-green-500 flex-shrink-0" />
                            ) : (
                              <div className="w-3.5 h-3.5 rounded-full border border-slate-300 dark:border-slate-600 flex-shrink-0" />
                            )}
                            <span className={`text-xs ${passwordChecks.hasUppercase ? 'text-green-600 dark:text-green-400 font-medium' : 'text-slate-500 dark:text-slate-400'}`}>
                              1 uppercase
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            {passwordChecks.hasLowercase ? (
                              <Check className="w-3.5 h-3.5 text-green-500 flex-shrink-0" />
                            ) : (
                              <div className="w-3.5 h-3.5 rounded-full border border-slate-300 dark:border-slate-600 flex-shrink-0" />
                            )}
                            <span className={`text-xs ${passwordChecks.hasLowercase ? 'text-green-600 dark:text-green-400 font-medium' : 'text-slate-500 dark:text-slate-400'}`}>
                              1 lowercase
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            {passwordChecks.hasNumber ? (
                              <Check className="w-3.5 h-3.5 text-green-500 flex-shrink-0" />
                            ) : (
                              <div className="w-3.5 h-3.5 rounded-full border border-slate-300 dark:border-slate-600 flex-shrink-0" />
                            )}
                            <span className={`text-xs ${passwordChecks.hasNumber ? 'text-green-600 dark:text-green-400 font-medium' : 'text-slate-500 dark:text-slate-400'}`}>
                              1 number
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            {passwordChecks.hasSpecial ? (
                              <Check className="w-3.5 h-3.5 text-green-500 flex-shrink-0" />
                            ) : (
                              <div className="w-3.5 h-3.5 rounded-full border border-slate-300 dark:border-slate-600 flex-shrink-0" />
                            )}
                            <span className={`text-xs ${passwordChecks.hasSpecial ? 'text-green-600 dark:text-green-400 font-medium' : 'text-slate-500 dark:text-slate-400'}`}>
                              1 special char
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            {passwordChecks.hasMatch ? (
                              <Check className="w-3.5 h-3.5 text-green-500 flex-shrink-0" />
                            ) : (
                              <div className="w-3.5 h-3.5 rounded-full border border-slate-300 dark:border-slate-600 flex-shrink-0" />
                            )}
                            <span className={`text-xs ${passwordChecks.hasMatch ? 'text-green-600 dark:text-green-400 font-medium' : 'text-slate-500 dark:text-slate-400'}`}>
                              Passwords match
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Verification code lives in a dialog (rendered at the
                        bottom of this component) that opens automatically on
                        every "Send Code to Email" click — the inline OTP field
                        was replaced by it. The submit button below reopens the
                        dialog if the dealer closed it. */}

                    {/* Terms and Conditions */}
                    <div
                      className={cn(
                        "space-y-2 p-4 rounded-2xl border transition-all duration-300",
                        signupErrors.acceptTerms
                          ? "border-red-400 dark:border-red-600 bg-red-50 dark:bg-red-950/20"
                          : acceptTerms
                          ? "border-green-300 dark:border-green-700 bg-green-50 dark:bg-green-900/10"
                          : "border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/30"
                      )}
                    >
<div className="flex items-start space-x-3">
  <input
    type="checkbox"
    id="acceptTerms"
    {...registerSignup("acceptTerms")}
    className="mt-1 h-4 w-4 shrink-0 rounded border-slate-300 text-primary focus:ring-primary focus:ring-offset-0"
    disabled={isPending}
  />

  <Label
    htmlFor="acceptTerms"
    className={cn(
      "text-xs leading-relaxed cursor-pointer flex-1 flex-wrap",
      signupErrors.acceptTerms
        ? "text-red-700 dark:text-red-300 font-bold"
        : acceptTerms
        ? "text-green-700 dark:text-green-300 font-medium"
        : "text-slate-600 dark:text-slate-400"
    )}
  >
    I agree to receive email notifications and accept the{" "}
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        setOpenPolicySheet("customer-agreement");
      }}
      className="font-extrabold hover:text-primary underline inline"
    >
      Customer Agreement
    </button>
    ,{" "}
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        setOpenPolicySheet("customer-terms");
      }}
      className="font-extrabold hover:text-primary underline inline"
    >
      Terms of Service
    </button>
    , and{" "}
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        setOpenPolicySheet("customer-privacy");
      }}
      className="font-extrabold hover:text-primary underline inline"
    >
      Privacy Policy
    </button>
    .
  </Label>
</div>
                      {signupErrors.acceptTerms && (
                        <p className="text-sm text-red-500 font-medium">
                          {signupErrors.acceptTerms.message}
                        </p>
                      )}
                    </div>

                    <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-900/10 border border-amber-100 dark:border-amber-900/30 flex gap-3">
                      <Info className="w-5 h-5 text-amber-500 shrink-0" />
                      <p className="text-[11px] text-amber-900 dark:text-amber-200 leading-normal font-medium">
                        Accounts require Admin approval before accessing
                        account features. You'll receive updates by{" "}
                        <span className="font-black">email-first</span> (SMS
                        optional if enabled by Admin policy).
                      </p>
                    </div>

                    {/* Referral Code (optional) — auto-fills from ?ref= URL param,
                        validates against /api/referrals/public/resolve/:code.
                        V3.1: this form CREATES a BUSINESS account — whether
                        the resolved referrer's role may refer a business is
                        decided by the backend role matrix (admin-tunable). */}
                    <ReferralCodeInput
                      onChange={setReferralCode}
                      disabled={isPending}
                      referralTargetRole="BUSINESS"
                    />

                    {/* Service-area guard: persistent block message right
                        above the final button — impossible to miss when the
                        dealer tries to continue with an outside-the-service-
                        area business. */}
                    {outOfStateBusiness && (
                      <div className="flex items-start gap-2.5 rounded-2xl border border-red-200 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 px-4 py-3">
                        <AlertCircle className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />
                        <p className="text-sm font-bold text-red-600 dark:text-red-400 leading-relaxed">
                          {outOfServiceStateBlockMessage()}
                        </p>
                      </div>
                    )}

                    <Button
                      type={otpSent && !otpVerified ? "button" : "submit"}
                      onClick={
                        otpSent && !otpVerified
                          ? () => setOtpDialogOpen(true)
                          : undefined
                      }
                      disabled={
                        isPending ||
                        !selectedBusiness ||
                        !acceptTerms ||
                        outOfStateBusiness ||
                        !passwordChecks.allValid
                      }
                      className={cn(
                        "w-full py-4 rounded-2xl transition flex items-center justify-center gap-2 text-lg font-extrabold",
                        !selectedBusiness ||
                          !acceptTerms ||
                          outOfStateBusiness ||
                          !passwordChecks.allValid
                          ? "bg-slate-300 dark:bg-slate-700 text-slate-500 dark:text-slate-400 cursor-not-allowed"
                          : "bg-primary text-slate-950 hover:shadow-xl hover:shadow-primary/20 hover:brightness-95",
                      )}
                    >
                      {isPending ? (
                        <>
                          <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-slate-950"></div>
                          {sendOtpMutation.isPending || resendCodeMutation.isPending ? "Sending Code..." : "Submitting..."}
                        </>
                      ) : !selectedBusiness ? (
                        "Select a business to continue"
                      ) : !passwordChecks.hasMatch ? (
                        "Confirm your password"
                      ) : !passwordChecks.allValid ? (
                        "Create a valid password"
                      ) : !acceptTerms ? (
                        "Accept the Terms & Conditions"
                      ) : outOfStateBusiness ? (
                        `${serviceStateListLabel()} Businesses Only`
                      ) : otpSent && !otpVerified ? (
                        <>
                          Enter Verification Code
                          <ArrowRight className="w-5 h-5" />
                        </>
                      ) : otpSent ? (
                        <>
                          Verify & Submit
                          <ArrowRight className="w-5 h-5" />
                        </>
                      ) : (
                        <>
                          Send Code to Email
                          <ArrowRight className="w-5 h-5" />
                        </>
                      )}
                    </Button>

                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed text-center">
                      {otpSent
                        ? "The code verifies your email — after that, your request just waits for admin approval."
                        : "We'll email a 6-digit verification code to confirm your email — after that, your request waits for admin approval."}
                    </p>

                    <p className="text-xs text-slate-500 dark:text-slate-400 text-center">
                      Service is available in {serviceStateListLabel()} only.
                    </p>
                  </form>
                </CardContent>
              </Card>
            </div>
          </section>
        ) : (
          /* Success/Pending Approval Panel */
          <section className={embedded ? "mt-6" : "mt-10"}>
            <Card className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl overflow-hidden">
              {/* Success Header with gradient */}
              <div className="relative bg-gradient-to-br from-primary/20 via-primary/10 to-transparent py-12 px-6 sm:px-10">
                <div className="absolute inset-0 bg-[radial-gradient(circle_at_30%_50%,rgba(16,185,129,0.1),transparent_50%)]" />
                <div className="relative flex flex-col items-center text-center">
                  {/* Animated Checkmark */}
                  <div className="relative mb-6">
                    <div className="w-24 h-24 rounded-full bg-gradient-to-br from-green-400 to-green-500 flex items-center justify-center shadow-lg shadow-green-500/30">
                      <CheckCircle className="w-12 h-12 text-white" />
                    </div>
                    <div className="absolute -inset-2 rounded-full border-2 border-green-400/30 animate-pulse" />
                  </div>
                  
                  <h2 className="text-3xl sm:text-4xl font-black text-slate-900 dark:text-white">
                    Sign-up Submitted!
                  </h2>
                  {signupReference && (
                    <div className="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                      <span className="text-xs font-bold text-slate-500 dark:text-slate-400">
                        Request reference:
                      </span>
                      <span className="text-sm font-black font-mono text-slate-900 dark:text-white">
                        {signupReference}
                      </span>
                    </div>
                  )}
                  <p className="text-lg text-slate-600 dark:text-slate-400 mt-3 max-w-md">
                    Thank you. Our team has received your sign-up request and
                    will contact you within 1-2 business days to set up your
                    account.
                  </p>
                  {submittedEmail && (
                    <p className="text-sm text-slate-600 dark:text-slate-400 mt-2 max-w-md">
                      A confirmation email has been sent to{" "}
                      <span className="font-bold text-slate-900 dark:text-white">
                        {submittedEmail}
                      </span>{" "}
                      — check your spam folder if it doesn't arrive.
                    </p>
                  )}
                  <p className="text-sm text-slate-600 dark:text-slate-400 mt-2 max-w-md">
                    You can log in before approval — your account shows as
                    pending, and delivery features unlock as soon as an admin
                    approves you.
                  </p>
                  
                  {/* Status Badge */}
                  <div className="mt-6 inline-flex items-center gap-2 px-4 py-2 rounded-full bg-amber-100 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800">
                    <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                    <span className="text-sm font-bold text-amber-700 dark:text-amber-300">
                      Under Review
                    </span>
                  </div>
                </div>
              </div>

              <CardContent className="p-6 sm:p-10">
                {/* What's Next Section */}
                <div className="mb-8">
                  <h3 className="text-lg font-black text-slate-900 dark:text-white mb-4 flex items-center gap-2">
                    <ArrowRight className="w-5 h-5 text-primary" />
                    What Happens Next?
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-700">
                      <div className="w-10 h-10 rounded-xl bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center mb-3">
                        <span className="text-lg font-black text-blue-600 dark:text-blue-400">1</span>
                      </div>
                      <h4 className="font-bold text-slate-900 dark:text-white text-sm">Sign-up Review</h4>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">Our team will carefully review your submitted information.</p>
                    </div>
                    <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-700">
                      <div className="w-10 h-10 rounded-xl bg-purple-100 dark:bg-purple-900/30 flex items-center justify-center mb-3">
                        <span className="text-lg font-black text-purple-600 dark:text-purple-400">2</span>
                      </div>
                      <h4 className="font-bold text-slate-900 dark:text-white text-sm">Onboarding Call</h4>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">Our onboarding team contacts you by phone or email (WhatsApp on request) to walk you through the platform.</p>
                    </div>
                    <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-700">
                      <div className="w-10 h-10 rounded-xl bg-green-100 dark:bg-green-900/30 flex items-center justify-center mb-3">
                        <span className="text-lg font-black text-green-600 dark:text-green-400">3</span>
                      </div>
                      <h4 className="font-bold text-slate-900 dark:text-white text-sm">Account Activation</h4>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">Once approved, you'll receive access to your account portal to start creating delivery orders.</p>
                    </div>
                  </div>
                </div>

                {/* Quick Info */}
                <div className="mb-8 p-4 rounded-2xl bg-slate-100 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700">
                  <div className="flex items-start gap-3">
                    <Info className="w-5 h-5 text-primary flex-shrink-0 mt-0.5" />
                    <div>
                      <p className="text-sm font-bold text-slate-900 dark:text-white">While You Wait</p>
                      <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
                        Our team reviews every request before onboarding. If you
                        manage high delivery volume, please have your monthly
                        order numbers ready when we contact you — this allows us
                        to offer you the best possible rates.
                      </p>
                    </div>
                  </div>
                </div>

                {/* Action Button */}
                <div className="flex flex-col sm:flex-row gap-3">
                  <Link
                    to="/"
                    className="flex-1 inline-flex items-center justify-center gap-2 px-6 py-4 rounded-2xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-bold border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 transition"
                  >
                    <Home className="w-5 h-5" />
                    Back to Home
                  </Link>
                </div>

                {/* Help / support contacts — WhatsApp + email, next to Back to Home */}
                <div className="mt-6 flex flex-col sm:flex-row flex-wrap items-center justify-center gap-2 sm:gap-4 text-sm">
                  <span className="text-slate-500 dark:text-slate-400">Questions?</span>
                  <a
                    href="https://wa.me/14243132168"
                    target="_blank"
                    rel="noreferrer"
                    className="font-bold text-primary hover:underline"
                  >
                    WhatsApp +1 (424) 313-2168
                  </a>
                  <a
                    href="mailto:support@101drivers.com"
                    className="font-bold text-primary hover:underline"
                  >
                    support@101drivers.com
                  </a>
                </div>
              </CardContent>
            </Card>
          </section>
        )}

        {/* Inline policy sheet — opens when a dealer clicks Customer Agreement /
            Terms of Service / Privacy Policy in the checkbox label. Renders
            above the form so the dealer keeps their entered data. */}
        <PolicySheet
          open={!!openPolicySheet}
          onOpenChange={(open) => {
            if (!open) setOpenPolicySheet(null);
          }}
          type={openPolicySheet ?? "customer-agreement"}
          fromSignUp
        />

        {/* ===== OTP verification dialog =====
            The verification code step is presented as a modal instead of an
            inline form field so it's impossible to miss after "Send Code to
            Email". Purely presentational change — the send / live-check /
            verify mutations and all their state (otpValue, otpVerified,
            otpAttempted, pendingSignupData) are exactly the ones the inline
            field used. Behavior:
              • Opens automatically on every "Send Code to Email" click and
                via the ?otp= email-link restore path (code prefilled).
              • Closable via X / Esc / overlay click — the dealer keeps
                everything they typed and the (now enabled) submit button
                reopens it ("Enter Verification Code").
              • "Verify & Submit" here submits the main signup form via the
                form="dealerSignupForm" attribute, so it runs the exact same
                validated onSignupSubmit path as the page's own button. */}
        <Dialog
          open={otpDialogOpen}
          onOpenChange={(open) => {
            // Don't allow closing while a send / verify / resend request is
            // in flight — avoids confusing half-submitted states.
            if (!open && isPending) return;
            setOtpDialogOpen(open);
          }}
        >
          <DialogContent className="sm:max-w-md rounded-2xl">
            <DialogHeader>
              <DialogTitle className="text-lg font-black text-slate-900 dark:text-white">
                Enter Verification Code
              </DialogTitle>
              <DialogDescription className="text-sm text-slate-500 dark:text-slate-400">
                We sent a 6-digit code to{" "}
                <span className="font-bold text-slate-700 dark:text-slate-200 break-all">
                  {pendingSignupData?.email || watchContactEmail || "your email"}
                </span>
                . Enter it below to verify and submit your sign-up — the code
                confirms your email, and then your request just waits for admin
                approval.
              </DialogDescription>
            </DialogHeader>
            {/* Same deliverability helper as the driver verify screen — spam
                filtering is the #1 "no code arrived" cause. The address is a
                real mailto: styled like the surrounding plain text (Tailwind
                preflight makes anchors inherit color/no underline; hover
                underline only). Sender address must match the backend
                MailService FROM (SMTP_FROM ?? "101 Drivers
                <info@101drivers.com>") — keep them in sync. */}
            <p className="text-xs leading-relaxed text-slate-400 dark:text-slate-500">
              Didn't get it? The code was sent from{' '}
              <a
                href="mailto:info@101drivers.com"
                className="hover:underline underline-offset-2"
              >
                info@101drivers.com
              </a>
              . Check your spam folder, or tap that address to save it to your
              contacts.
            </p>

            <div className="space-y-3">
              <div className="relative">
                <Input
                  id="otp"
                  value={otpValue}
                  onChange={(e) => {
                    // Digits only, hard-capped at 6 — applies to typing AND
                    // paste, on every platform.
                    setOtpValue(e.target.value.replace(/\D/g, "").slice(0, 6));
                  }}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]*"
                  className={cn(
                    "h-14 rounded-2xl text-center text-lg tracking-widest font-mono border-2 transition-colors outline-none",
                    otpVerified
                      ? "border-green-400 dark:border-green-500 bg-green-50 dark:bg-green-950/30 focus:border-green-500 focus:ring-2 focus:ring-green-200 pr-14"
                      : otpAttempted && otpValue.length === 6
                      ? "border-red-400 dark:border-red-500 bg-red-50 dark:bg-red-950/30 focus:border-red-500 focus:ring-2 focus:ring-red-200 pr-14"
                      : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:border-slate-400 dark:focus:border-slate-500 focus:ring-2 focus:ring-slate-200 dark:focus:ring-slate-700"
                  )}
                  placeholder="••••••"
                  maxLength={6}
                  disabled={isPending}
                  autoFocus
                />
                {/* Status icon on the right */}
                {(otpVerified || (otpAttempted && otpValue.length === 6 && !verifyOtpCheckMutation.isPending)) && (
                  <div className="absolute right-4 top-1/2 -translate-y-1/2 flex items-center">
                    {otpVerified ? (
                      <CheckCircle className="w-6 h-6 text-green-500" />
                    ) : (
                      <X className="w-6 h-6 text-red-500" />
                    )}
                  </div>
                )}
                {verifyOtpCheckMutation.isPending && otpValue.length === 6 && !otpVerified && (
                  <div className="absolute right-4 top-1/2 -translate-y-1/2 flex items-center">
                    <div className="animate-spin rounded-full h-5 w-5 border-2 border-slate-300 border-t-slate-600" />
                  </div>
                )}
              </div>
              <p className={cn(
                "text-[11px] font-medium",
                otpVerified
                  ? "text-green-600 dark:text-green-400"
                  : otpAttempted && otpValue.length === 6
                  ? "text-red-500"
                  : "text-slate-500"
              )}>
                {otpVerified
                  ? "Verified"
                  : otpAttempted && otpValue.length === 6
                  ? "Invalid code — please check and re-enter"
                  : "Enter the 6-digit code sent to your email."}
              </p>
            </div>

            {/* Stack the actions on narrow screens (full-width buttons);
                side-by-side with the resend link from sm up. */}
            <DialogFooter className="mt-2 flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  if (pendingSignupData) {
                    resendCodeMutation.mutate(pendingSignupData);
                  }
                }}
                disabled={resendCodeMutation.isPending}
                className="text-xs h-10 sm:h-9 px-3 text-primary hover:text-primary/80 font-semibold"
              >
                {resendCodeMutation.isPending ? (
                  <>
                    <div className="animate-spin rounded-full h-3 w-3 border-b-2 border-primary mr-2"></div>
                    Sending...
                  </>
                ) : (
                  "Resend Code"
                )}
              </Button>
              <Button
                type="submit"
                form="dealerSignupForm"
                disabled={isPending || !otpVerified}
                className={cn(
                  "w-full sm:w-auto py-3 rounded-2xl font-extrabold sm:min-w-[160px]",
                  otpVerified
                    ? "bg-primary text-slate-950 hover:brightness-95"
                    : "bg-slate-300 dark:bg-slate-700 text-slate-500 dark:text-slate-400 cursor-not-allowed",
                )}
              >
                {verifyOtpMutation.isPending ? (
                  <>
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-slate-950"></div>
                    Submitting...
                  </>
                ) : otpVerified ? (
                  "Verify & Submit"
                ) : (
                  "Enter Valid Code"
                )}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
    </div>
  );
}
