import React, { useState, useEffect, useRef, useCallback } from 'react'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { cn } from '@/lib/utils'
import { useTheme } from '@/lib/theme'
import { toast } from 'sonner'
import {
  ArrowLeft,
  LogOut,
  Sun,
  Moon,
  Verified,
  Mail,
  Clock as Schedule,
  Info,
  AlertCircle,
  CheckCircle,
  Check,
  ArrowRight as ArrowForward,
  Receipt as ReceiptLong,
  Car,
  Inbox,
  ShieldCheck,
  ExternalLink,
  Loader2,
  Star,
  User,
  Copy,
  Gift,
  Users,
  Banknote,
  PartyPopper,
  CheckCircle2,
  Settings2,
} from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { CustomizeCodeDialog } from '@/components/referral/CustomizeCodeDialog'
import { StripeOnboardingBriefingDialog } from '@/components/stripe/StripeOnboardingBriefingDialog'
import { Button } from '@/components/ui/button'
import {
  useDataQuery,
  useDataMutation,
  getUser,
  performSignOut,
} from '@/lib/tanstack/dataQuery'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

// Simplified payout type options
const payoutTypeOptions = [
  { value: 'ach', label: 'Bank transfer (ACH)' },
  { value: 'checking', label: 'Checking account' },
  { value: 'savings', label: 'Savings account' },
]

export default function DriverWalletPage() {
  const [mounted, setMounted] = useState(false)
  const [payoutType, setPayoutType] = useState('ach')
  const [accountHolder, setAccountHolder] = useState('')
  const [routingNumber, setRoutingNumber] = useState('')
  const [accountNumber, setAccountNumber] = useState('')
  const [referralDialogOpen, setReferralDialogOpen] = useState(false)
  const [customizeDialogOpen, setCustomizeDialogOpen] = useState(false)
  const [countdown, setCountdown] = useState(20)
  const countdownTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const { theme, setTheme } = useTheme()
  const navigate = useNavigate()
  const user = getUser()
  const API_URL = import.meta.env.VITE_API_URL

  // ── Driver Profile ─────────────────────────────────────────
  const { data: driverProfile } = useDataQuery<any>({
    apiEndPoint: `${API_URL}/api/referrals/driver-profile`,
    noFilter: true,
  })

  // ── Referral Code & Stats ──────────────────────────────────
  const { data: referralCodeData } = useDataQuery<any>({
    apiEndPoint: `${API_URL}/api/referrals/my-referral-code`,
    noFilter: true,
  })

  const { data: referralStats } = useDataQuery<any>({
    apiEndPoint: `${API_URL}/api/referrals/my-stats`,
    noFilter: true,
  })

  const referralCode = referralCodeData?.referralCode || ''

  // ── Referral History ───────────────────────────────────────
  const { data: referralHistory } = useDataQuery<any>({
    apiEndPoint: `${API_URL}/api/referrals/my-referrals`,
    noFilter: true,
  })

  const referrals = referralHistory?.referrals || []

  // ── V3: Referred-side progress ("show BOTH sides live progress") ──
  // If THIS driver was referred, show their own referral progress banner:
  // deliveries completed out of the trigger count + days remaining.
  const { data: referredStatus } = useDataQuery<any>({
    apiEndPoint: `${API_URL}/api/referrals/my-referred-status`,
    noFilter: true,
  })

  // ── Referral Program Config (admin-configurable, V2 PER_DELIVERY model) ─
  // Drives every dynamic value on the "Refer a Friend" card:
  // The old config fetches the same /api/referrals/program-config endpoint.
  // V2 fields (perDeliveryPersonalReferrerAmountCents, etc.) are available
  // on the response but for the driver wallet we only need:
  //   - referredRewardAmount: $50 bonus per referred driver (on 5th delivery)
  //   - requiredDeliveries: 5 (the bonus trigger count)
  //   - isActive: master on/off. When false, the card shows a paused
  //     notice and the action button is hidden (referral history stays).
  //   - rewardTrigger: 'ON_APPROVED' | 'ON_DELIVERIES_COMPLETED'
  //   - requiredDeliveries: N when trigger = ON_DELIVERIES_COMPLETED
  //   - timeLimitMode: 'CALENDAR_RANGE' | 'FOREVER'
  //   - windowStartDate, windowEndDate: when CALENDAR_RANGE
  //   - referrerRewardAmount: $ per tier (per `referralThreshold` successful referrals)
  //   - referralThreshold: successful referrals per tier
  //   - referredGetsReward: does the referred driver also get paid?
  //   - referredRewardAmount: one-shot $ to the referred driver
  //
  // V2 spec defaults: $50 bonus per referred driver on 5th paid delivery.
  // OLD defaults (commented out — TIERED model, can revert if needed):
  // const DEFAULT_REFERRAL_CONFIG = {
  //   isActive: true,
  //   rewardTrigger: 'ON_DELIVERIES_COMPLETED' as const,
  //   requiredDeliveries: 30,
  //   timeLimitMode: 'CALENDAR_RANGE' as const,
  //   windowStartDate: null as string | null,
  //   windowEndDate: null as string | null,
  //   referrerRewardAmount: 150,
  //   referralThreshold: 20,
  //   referredGetsReward: true,
  //   referredRewardAmount: 150 as number | null,
  // }
  const DEFAULT_REFERRAL_CONFIG = {
    isActive: true,
    rewardTrigger: 'ON_DELIVERIES_COMPLETED' as const,
    requiredDeliveries: 5, // V2: 5th paid delivery triggers the $50 bonus
    timeLimitMode: 'FOREVER' as const, // V2: codes never expire
    windowStartDate: null as string | null,
    windowEndDate: null as string | null,
    referrerRewardAmount: 50, // V2: $50 bonus per referred driver
    referralThreshold: 1, // V2: not tiered — 1 referral = 1 bonus
    referredGetsReward: false, // V2: the REFERRED driver doesn't get paid — the REFERRER does
    referredRewardAmount: 50 as number | null, // V2: $50 to the referrer
  }
  // Fail-closed: when the program-config fetch fails or hasn't resolved yet,
  // treat the program as NOT active — the copy/share buttons must never be
  // available while the real master-switch state is unknown (the admin can
  // have the program paused; sharing a dead link is worse than a brief
  // loading state). `referralConfigLoading` lets the UI show a neutral
  // loading hint instead of a misleading "paused" message.
  const { data: referralConfigData, isLoading: referralConfigLoading } = useDataQuery<any>({
    apiEndPoint: `${API_URL}/api/referrals/program-config`,
    noFilter: true,
  })
  const referralConfig = {
    isActive:
      typeof referralConfigData?.isActive === 'boolean'
        ? referralConfigData.isActive
        : false,
    rewardTrigger:
      referralConfigData?.rewardTrigger === 'ON_APPROVED' ||
      referralConfigData?.rewardTrigger === 'ON_DELIVERIES_COMPLETED'
        ? referralConfigData.rewardTrigger
        : DEFAULT_REFERRAL_CONFIG.rewardTrigger,
    requiredDeliveries:
      typeof referralConfigData?.requiredDeliveries === 'number'
        ? referralConfigData.requiredDeliveries
        : DEFAULT_REFERRAL_CONFIG.requiredDeliveries,
    timeLimitMode:
      referralConfigData?.timeLimitMode === 'CALENDAR_RANGE' ||
      referralConfigData?.timeLimitMode === 'FOREVER'
        ? referralConfigData.timeLimitMode
        : DEFAULT_REFERRAL_CONFIG.timeLimitMode,
    windowStartDate:
      typeof referralConfigData?.windowStartDate === 'string'
        ? referralConfigData.windowStartDate
        : DEFAULT_REFERRAL_CONFIG.windowStartDate,
    windowEndDate:
      typeof referralConfigData?.windowEndDate === 'string'
        ? referralConfigData.windowEndDate
        : DEFAULT_REFERRAL_CONFIG.windowEndDate,
    referrerRewardAmount:
      typeof referralConfigData?.referrerRewardAmount === 'number'
        ? referralConfigData.referrerRewardAmount
        : DEFAULT_REFERRAL_CONFIG.referrerRewardAmount,
    referralThreshold:
      typeof referralConfigData?.referralThreshold === 'number'
        ? referralConfigData.referralThreshold
        : DEFAULT_REFERRAL_CONFIG.referralThreshold,
    referredGetsReward:
      typeof referralConfigData?.referredGetsReward === 'boolean'
        ? referralConfigData.referredGetsReward
        : DEFAULT_REFERRAL_CONFIG.referredGetsReward,
    referredRewardAmount:
      typeof referralConfigData?.referredRewardAmount === 'number'
        ? referralConfigData.referredRewardAmount
        : DEFAULT_REFERRAL_CONFIG.referredRewardAmount,
    // V3: the actual $50 trigger count lives on perDeliveryBonusTriggerCount
    // (requiredDeliveries is the legacy TIERED field and stays at 30)
    triggerCount:
      typeof referralConfigData?.perDeliveryBonusTriggerCount === 'number' &&
      referralConfigData.perDeliveryBonusTriggerCount >= 1
        ? referralConfigData.perDeliveryBonusTriggerCount
        : 5,
  }

  // Build the human-readable description string for the "Refer a Friend" card.
  // Every number comes from the LIVE program config (/referrals/program-config)
  // so admin changes show up here immediately. Copy follows the owner's
  // canonical referral terms — "independent driver" and "booked job",
  // never staff-recruitment language ("join", "become drivers", "recruit",
  // "hire"). Drivers can refer independent drivers and personal customers
  // (per the who-refers-whom role matrix) but NOT businesses — so the $10
  // business-referral amount is intentionally NOT listed on this card.
  const buildReferralDescription = () => {
    const bonusAmount =
      typeof referralConfigData?.perDeliveryReferredBonusCents === 'number' &&
      referralConfigData.perDeliveryReferredBonusCents > 0
        ? referralConfigData.perDeliveryReferredBonusCents / 100
        : 50
    const triggerCount =
      (typeof referralStats?.triggerCount === 'number' && referralStats.triggerCount >= 1
        ? referralStats.triggerCount
        : null) ??
      referralConfig.triggerCount ??
      5
    const residentialAmount =
      typeof referralConfigData?.residentialReferralAmountCents === 'number' &&
      referralConfigData.residentialReferralAmountCents > 0
        ? referralConfigData.residentialReferralAmountCents / 100
        : 5

    return `Earn $${bonusAmount} when an independent driver you refer signs up and completes their ${triggerCount}th booked job, and $${residentialAmount} when a personal customer you refer completes their first paid delivery.`
  }

  // ── Fetch real earnings data ───────────────────────────────
  const { data: earningsData, refetch: refetchEarnings } = useDataQuery<any>({
    apiEndPoint: `${import.meta.env.VITE_API_URL}/api/driverPayouts/my-earnings`,
    noFilter: true,
  })

  // Use real data when available, fall back to zeros
  const wallet = earningsData
    ? {
        availableBalance: earningsData.availableBalance || 0,
        pending: earningsData.pendingAmount || 0,
        thisWeek: earningsData.weeklyEarnings || 0,
        ytd: earningsData.yearlyEarnings || 0,
        monthlyEarnings: earningsData.monthlyEarnings || 0,
        totalEarnings: earningsData.totalEarnings || 0,
        totalTips: earningsData.totalTips || 0,
        payouts: (earningsData.payouts || []).map((p: any) => ({
          date: new Date(p.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
          amount: p.netAmount,
          method: 'ACH',
          deliveryId: p.delivery?.id,
          pickup: p.delivery?.pickupAddress,
          dropoff: p.delivery?.dropoffAddress,
          status: {
            label: p.status === 'PAID' ? 'Paid' : p.status === 'ELIGIBLE' ? 'Available' : p.status === 'PENDING' ? 'Processing' : p.status,
            color: p.status === 'PAID' ? 'primary' : p.status === 'ELIGIBLE' ? 'green' : p.status === 'PENDING' ? 'slate' : 'amber',
            icon: p.status === 'PAID' ? CheckCircle : p.status === 'ELIGIBLE' ? CheckCircle : p.status === 'PENDING' ? Schedule : AlertCircle,
          },
        })),
      }
    : {
        availableBalance: 0,
        pending: 0,
        thisWeek: 0,
        ytd: 0,
        monthlyEarnings: 0,
        totalEarnings: 0,
        totalTips: 0,
        payouts: [],
      }

  // ── Payout cadence config (from my-earnings PAYOUT_SETTINGS) ──
  // The weekly sweep is THE payout rail — the wallet tells the driver
  // when money moves instead of offering manual cash-out (which is
  // setting-gated; backend rejects it when driverCashoutEnabled=false).
  const payoutConfig = earningsData?.payoutConfig ?? {
    driverCashoutEnabled: false,
    autoTransferOnCompletion: false,
    minimumWeeklyPayoutDollars: 0.5,
    // No hardcoded schedule here — the cadence text is CONFIG-DRIVEN from
    // the backend (PAYOUT_SETTINGS via my-earnings). An empty fallback
    // renders a schedule-free sentence instead of inventing a day/time.
    weeklyPayoutSummary: '',
  }

  // Cadence copy is CONFIG-DRIVEN: every schedule claim on this page comes
  // from PAYOUT_SETTINGS (admin-configurable). When the summary is absent
  // the sentences render without any day/time claim.
  const cadenceSummary = payoutConfig?.weeklyPayoutSummary || ''
  const cadenceClause = cadenceSummary ? ` — ${cadenceSummary}` : ''

  // ── Fetch saved bank account ──────────────────────────
  // RESTORED by owner decision (was retired in the legacy bank-rail
  // cleanup): these calls hit GET/POST /driverPayouts/my-bank-account,
  // which feed DriverBankAccount — the data source of the Wise
  // BatchTransfer CSV export used by admin and insurance workflows.
  const { data: bankAccountData } = useDataQuery<any>({
    apiEndPoint: `${API_URL}/api/driverPayouts/my-bank-account`,
    noFilter: true,
  })
  useEffect(() => {
    if (bankAccountData) {
      setAccountHolder(bankAccountData?.accountHolderName || '')
      setRoutingNumber(bankAccountData?.routingNumber || '')
      setAccountNumber(bankAccountData?.accountNumber || '')
      if (bankAccountData?.accountType) setPayoutType(bankAccountData?.accountType === 'checking' ? 'checking' : bankAccountData?.accountType === 'savings' ? 'savings' : 'ach')
    }
  }, [bankAccountData])

  // Save bank account
  const saveBankAccountMutation = useDataMutation<any, any>({
    apiEndPoint: `${API_URL}/api/driverPayouts/my-bank-account`,
    method: 'POST',
    onSuccess: () => {
      toast.success('Payout method saved', {
        description: 'Your bank account information has been updated securely.',
      })
    },
    onError: (error: any) => {
      toast.error('Failed to save', { description: error?.message })
    },
  })

  // ── Stripe Connect onboarding ──────────────────────
  const { data: connectStatus, refetch: refetchConnectStatus } = useDataQuery<{
    setupComplete: boolean;
    needsOnboarding: boolean;
    /** Task 122 name-mismatch flag (flag-only — see StripeOnboardingBriefingDialog + backend). */
    nameOnStripe?: string | null;
    profileName?: string | null;
    nameMatchesProfile?: boolean | null;
  }>({
    apiEndPoint: `${API_URL}/api/payments/stripe/connect/status/${user?.profileId}`,
    enabled: !!user?.profileId,
    noFilter: true,
    staleTime: 30 * 1000,
  })

  const connectOnboardingMutation = useDataMutation<{ url: string }, { driverId: string }>({
    apiEndPoint: `${API_URL}/api/payments/stripe/connect/onboarding`,
    method: 'POST',
    onSuccess: (data) => {
      if (data?.url) {
        window.open(data.url, '_blank')
      }
    },
    onError: (error: any) => {
      toast.error('Failed to start payout setup', { description: error?.message })
    },
  })

  // ── Pre-Stripe briefing dialog (Task 122) ──────────
  // The button no longer redirects immediately: it first shows a briefing
  // (legal name, bank verification, phone code) so drivers know exactly
  // what to enter at Stripe's hosted form. Fully decoupled — the dialog
  // component is presentation-only; this page owns the actual mutation.
  const [stripeBriefingOpen, setStripeBriefingOpen] = useState(false)

  const requestStripeOnboarding = () => {
    if (!user?.profileId) return
    setStripeBriefingOpen(true)
  }

  const confirmStripeOnboarding = () => {
    if (!user?.profileId) return
    setStripeBriefingOpen(false)
    connectOnboardingMutation.mutate({ driverId: user.profileId })
  }

  // ── Withdrawal / Instant Payout mutations ──────────────────
  const freeWithdrawalMutation = useDataMutation<any, void>({
    apiEndPoint: `${API_URL}/api/driverPayouts/request-withdrawal`,
    method: 'POST',
    onSuccess: (data) => {
      toast.success('Withdrawal requested!', {
        description: data?.message || 'Your funds will arrive in 1-2 business days.',
      })
      refetchEarnings()
    },
    onError: (error: any) => {
      toast.error('Withdrawal failed', { description: error?.message })
    },
  })

  // ── Theme handling ─────────────────────────────────────────
  useEffect(() => {
    setMounted(true)
  }, [])

  // Handle return from Stripe Connect onboarding
  const search = useSearch({ strict: false }) as Record<string, string>
  useEffect(() => {
    if (search?.stripe === 'complete') {
      refetchConnectStatus()
      toast.success('Stripe account linked!', {
        description: cadenceSummary
          ? `Your payout setup is complete. Your balance will transfer automatically — ${cadenceSummary}.`
          : 'Your payout setup is complete. Your balance will transfer automatically per the configured payout schedule.',
      })
    }
  }, [search])

  const toggleTheme = () => {
    setTheme(theme === 'dark' ? 'light' : 'dark')
    toast.success(`${theme === 'dark' ? 'Light' : 'Dark'} mode activated`)
  }

  const handleSignOut = () => {
    performSignOut()
    toast.success('Signed out successfully')
    navigate({ to: '/driver-signin' })
  }

  const handleFreeWithdrawal = () => {
    if (wallet.availableBalance < 50) {
      toast.error('Insufficient balance', {
        description: `You need at least $50.00 to withdraw. Current balance: $${wallet.availableBalance.toFixed(2)}`,
      })
      return
    }
    freeWithdrawalMutation.mutate()
  }

  const handleSavePayoutMethod = () => {
    if (!accountHolder || !routingNumber || !accountNumber) {
      toast.error('Please fill in all fields', {
        description: 'Account holder name, routing number, and account number are required.',
      })
      return
    }
    saveBankAccountMutation.mutate({
      accountHolderName: accountHolder,
      routingNumber,
      accountNumber,
      accountType: payoutType,
    })
  }

  // ── Referral dialog handler ────────────────────────────────
  // V2: share URL goes to /test-referral/CODE (not /driver-onboarding?ref=CODE)
  // so the recipient sees the referral landing page with the referrer's name,
  // QR code, and 3 signup CTAs (Driver / Dealer / Customer).
  const shareUrl = `${window.location.origin}/test-referral/${referralCode}`

  const openReferralDialog = useCallback(async () => {
    // Copy link to clipboard immediately
    try {
      await navigator.clipboard.writeText(shareUrl)
    } catch {
      // Clipboard may fail in some contexts — that's OK
    }
    setCountdown(20)
    setReferralDialogOpen(true)
  }, [shareUrl])

  const closeReferralDialog = useCallback(() => {
    setReferralDialogOpen(false)
    if (countdownTimerRef.current) {
      clearInterval(countdownTimerRef.current)
      countdownTimerRef.current = null
    }
    setCountdown(20)
  }, [])

  // Auto-dismiss countdown
  useEffect(() => {
    if (referralDialogOpen && countdown > 0) {
      countdownTimerRef.current = setInterval(() => {
        setCountdown((prev) => prev - 1)
      }, 1000)
    } else if (countdown <= 0) {
      if (countdownTimerRef.current) {
        clearInterval(countdownTimerRef.current)
        countdownTimerRef.current = null
      }
      setReferralDialogOpen(false)
      setCountdown(20)
    }
    return () => {
      if (countdownTimerRef.current) {
        clearInterval(countdownTimerRef.current)
        countdownTimerRef.current = null
      }
    }
  }, [referralDialogOpen, countdown])

  // ── Confetti particle component ─────────────────────────────
  const ConfettiBurst = () => {
    const colors = ['#10b981', '#f59e0b', '#3b82f6', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6']
    const particles = Array.from({ length: 30 }, (_, i) => ({
      id: i,
      color: colors[i % colors.length],
      x: Math.random() * 100,
      delay: Math.random() * 0.6,
      duration: 1.2 + Math.random() * 0.8,
      size: 4 + Math.random() * 6,
      type: Math.random() > 0.5 ? 'circle' : 'rect',
      rotation: Math.random() * 360,
    }))

    return (
      <div className="absolute inset-0 pointer-events-none overflow-hidden z-10">
        {particles.map((p) => (
          <div
            key={p.id}
            className="absolute animate-confetti"
            style={{
              left: `${p.x}%`,
              top: '-5%',
              width: `${p.size}px`,
              height: `${p.type === 'rect' ? `${p.size * 0.6}px` : `${p.size}px`}`,
              backgroundColor: p.color,
              borderRadius: p.type === 'circle' ? '50%' : '2px',
              animationDelay: `${p.delay}s`,
              animationDuration: `${p.duration}s`,
              transform: `rotate(${p.rotation}deg)`,
              opacity: 0,
            }}
          />
        ))}
      </div>
    )
  }

  // ── Status badge component ─────────────────────────────────
  const StatusBadge = ({
    status,
    color = 'slate',
    icon: Icon,
    className,
  }: {
    status: string;
    color?: string;
    icon?: any;
    className?: string;
  }) => {
    const colors: Record<string, string> = {
      primary: 'bg-primary/10 border-primary/25 text-primary-foreground',
      slate: 'bg-slate-100 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300',
      amber: 'bg-amber-50 dark:bg-amber-900/10 border-amber-100 dark:border-amber-900/30 text-amber-900 dark:text-amber-200',
      emerald: 'bg-emerald-50 dark:bg-emerald-900/10 border-emerald-100 dark:border-emerald-900/30 text-emerald-900 dark:text-emerald-200',
      green: 'bg-emerald-50 dark:bg-emerald-900/10 border-emerald-100 dark:border-emerald-900/30 text-emerald-900 dark:text-emerald-200',
    }

    const StatusIcon = Icon || CheckCircle

    return (
      <Badge
        variant="outline"
        className={cn(
          'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-extrabold border',
          colors[color] || colors.slate,
          className,
        )}
      >
        <StatusIcon className="w-3.5 h-3.5" />
        {status}
      </Badge>
    )
  }

  // ── Referral status helper ─────────────────────────────────
  const getReferralStatusBadge = (ref: any) => {
    switch (ref.status) {
      case 'REGISTERED':
        return (
          <Badge
            variant="outline"
            className="bg-slate-100 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-extrabold border"
          >
            Signed up
          </Badge>
        )
      case 'TRIPPING':
        return (
          <Badge
            variant="outline"
            className="bg-amber-50 dark:bg-amber-900/10 border-amber-100 dark:border-amber-900/30 text-amber-900 dark:text-amber-200 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-extrabold border"
          >
            {/* V3: "Delivery X of 5" — X from the completed PAID delivery
                counter, Y from the perDeliveryBonusTriggerCount (5). The
                old code read requiredDeliveries (legacy TIERED field, 30). */}
            Delivery {ref.completedPaidDeliveries ?? ref.tripsCompleted ?? 0} of {referralConfig.triggerCount}
            {typeof ref.daysRemaining === 'number' && (
              <span className="font-bold">· {ref.daysRemaining}d left</span>
            )}
          </Badge>
        )
      case 'EXPIRED':
        return (
          <Badge
            variant="outline"
            className="bg-red-50 dark:bg-red-900/10 border-red-100 dark:border-red-900/30 text-red-700 dark:text-red-300 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-extrabold border"
          >
            <AlertCircle className="w-3.5 h-3.5" />
            Expired — window closed
          </Badge>
        )
      case 'COMPLETED':
        return (
          <Badge
            variant="outline"
            className="bg-emerald-50 dark:bg-emerald-900/10 border-emerald-100 dark:border-emerald-900/30 text-emerald-900 dark:text-emerald-200 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-extrabold border"
          >
            <CheckCircle className="w-3.5 h-3.5" />
            Completed
          </Badge>
        )
      case 'REWARD_PAID':
        return (
          <Badge
            variant="outline"
            className="bg-emerald-50 dark:bg-emerald-900/10 border-emerald-200 dark:border-emerald-800/40 text-emerald-900 dark:text-emerald-200 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-extrabold border"
          >
            <Gift className="w-3.5 h-3.5" />
            ${ref.referredRewardAmount ?? ref.rewardAmount ?? referralConfig.referredRewardAmount ?? 0} earned
          </Badge>
        )
      default:
        return (
          <Badge
            variant="outline"
            className="bg-slate-100 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-extrabold border"
          >
            {ref.status}
          </Badge>
        )
    }
  }

  // ── Initials from name ─────────────────────────────────────
  const getInitials = (name: string) => {
    return name
      .split(' ')
      .map((n: string) => n[0])
      .join('')
      .toUpperCase()
      .slice(0, 2)
  }

  return (
    <div className="min-h-screen bg-background-light dark:bg-background-dark font-sans antialiased text-slate-900 dark:text-white">
      {/* Header */}
      <header className="sticky top-0 z-40 w-full bg-white/85 dark:bg-background-dark/80 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-[900px] mx-auto px-5 sm:px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Link
              to="/driver/preferences"
              className="w-10 h-10 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 transition flex items-center justify-center"
              aria-label="Back"
            >
              <ArrowLeft className="w-5 h-5" />
            </Link>
            <div>
              <div className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                Driver
              </div>
              <div className="text-sm font-extrabold text-slate-900 dark:text-white">
                Wallet
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* <Button
              variant="outline"
              size="icon"
              className="w-10 h-10 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 transition"
              onClick={handleSignOut}
              aria-label="Sign out"
            >
              <LogOut className="w-4 h-4" />
            </Button> */}
            <Button
              variant="outline"
              size="icon"
              className="w-10 h-10 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 transition"
              onClick={toggleTheme}
              aria-label="Toggle theme"
            >
              {mounted && theme === 'dark' ? (
                <Sun className="w-4 h-4" />
              ) : (
                <Moon className="w-4 h-4" />
              )}
            </Button>
          </div>
        </div>
      </header>

      <main className="max-w-[900px] mx-auto px-5 sm:px-6 py-6 pb-28 space-y-6">
        {/* ═══════════════════════════════════════════════════════
            1. Driver Profile Header
        ═══════════════════════════════════════════════════════ */}
        <Card className="border-slate-200 dark:border-slate-800 shadow-lg">
          <CardContent className="p-6 sm:p-7">
            <div className="flex flex-col items-center text-center gap-4">
              {/* Avatar */}
              {driverProfile?.profilePhotoUrl ? (
                <img
                  src={driverProfile.profilePhotoUrl}
                  alt={driverProfile.fullName || 'Driver'}
                  className="w-20 h-20 rounded-full object-cover border-4 border-primary/20 shadow-lg"
                />
              ) : (
                <div className="w-20 h-20 rounded-full bg-primary/10 border-4 border-primary/20 flex items-center justify-center shadow-lg">
                  {driverProfile?.fullName ? (
                    <span className="text-2xl font-black text-primary">
                      {getInitials(driverProfile.fullName)}
                    </span>
                  ) : (
                    <User className="w-9 h-9 text-primary" />
                  )}
                </div>
              )}

              {/* Name */}
              <div>
                <h2 className="text-xl font-black text-slate-900 dark:text-white">
                  {driverProfile?.fullName || 'Driver'}
                </h2>
                {driverProfile?.email && (
                  <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
                    {driverProfile.email}
                  </p>
                )}
              </div>

              {/* Rating & Trips badges */}
              <div className="flex items-center gap-3 flex-wrap justify-center">
                {driverProfile?.avgRating != null && (
                  <div className="inline-flex items-center gap-1.5 px-4 py-2 rounded-2xl bg-amber-50 dark:bg-amber-900/10 border border-amber-100 dark:border-amber-900/30">
                    <Star className="w-4 h-4 text-amber-500 fill-amber-500" />
                    <span className="text-sm font-extrabold text-amber-900 dark:text-amber-200">
                      {Number(driverProfile.avgRating).toFixed(1)}
                    </span>
                    {driverProfile.totalRatings != null && (
                      <span className="text-[11px] text-amber-700 dark:text-amber-400">
                        ({driverProfile.totalRatings})
                      </span>
                    )}
                  </div>
                )}
                {driverProfile?.completedTrips != null && (
                  <div className="inline-flex items-center gap-1.5 px-4 py-2 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700">
                    <Car className="w-4 h-4 text-primary" />
                    <span className="text-sm font-extrabold text-slate-900 dark:text-white">
                      {driverProfile.completedTrips} trips
                    </span>
                  </div>
                )}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* ═══════════════════════════════════════════════════════
            2. Refer a Friend Section
        ═══════════════════════════════════════════════════════ */}
        <Card className="border-emerald-200 dark:border-emerald-800/40 shadow-lg relative overflow-hidden">
          <div className="absolute -top-10 -right-10 w-44 h-44 bg-emerald-500/10 rounded-full blur-3xl"></div>
          <CardHeader className="relative z-10">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="w-11 h-11 rounded-2xl bg-emerald-100 dark:bg-emerald-900/20 flex items-center justify-center flex-shrink-0">
                  <Gift className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                </div>
                <div className="space-y-1.5">
                  {/* Title without an amount: the card lists the two rewards a
                      driver referrer can actually earn ($50 independent driver,
                      $5 personal customer) — the legacy tier figure that used
                      to sit here ($150) is not part of the advertised terms. */}
                  <CardTitle className="text-lg font-black">
                    Refer a Friend &amp; Earn
                  </CardTitle>
                  <CardDescription className="text-sm leading-relaxed">
                    {referralConfigLoading
                      ? 'Loading referral program…'
                      : referralConfig.isActive
                        ? buildReferralDescription()
                        : 'The referral program is currently paused. Your accrued rewards remain yours — see Referral History below for your past referrals and earnings.'}
                  </CardDescription>
                  {/* Authoritative reward schedule — same deep link as the
                      customer referral card. */}
                  <a
                    href="/referral-terms"
                    className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 hover:underline"
                  >
                    Referral Program Terms
                  </a>
                </div>
              </div>
            </div>
          </CardHeader>
          <CardContent className="relative z-10 space-y-4">
            {/* Referral code display — hidden entirely when program is
                paused (#6). The code itself can't be used to refer new
                drivers (applyReferral is blocked server-side), so showing
                the code + Copy button would be misleading. Stats row +
                history stay visible so the driver can see their progress. */}
            {referralCode && referralConfig.isActive && (
              <div className="flex items-center gap-3 p-4 rounded-2xl bg-white dark:bg-slate-950 border border-emerald-100 dark:border-emerald-900/30">
                <div className="flex-1 min-w-0">
                  <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-1">
                    Your referral code
                  </p>
                  <p className="text-lg font-black text-slate-900 dark:text-white tracking-wider">
                    {referralCode}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-10 px-4 rounded-2xl border-emerald-200 dark:border-emerald-800/40 bg-emerald-50 dark:bg-emerald-900/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/20 font-extrabold transition inline-flex items-center gap-2"
                  onClick={async () => {
                    // Copy CODE only (not the link) — the "Share" button below opens the dialog with the link + QR
                    try {
                      await navigator.clipboard.writeText(referralCode)
                      toast.success('Code copied', { description: referralCode })
                    } catch {
                      toast.error('Could not copy')
                    }
                  }}
                >
                  <Copy className="w-4 h-4" />
                  Copy Code
                </Button>
                {/* Customize button — only shown if code is NOT locked yet */}
                {referralCodeData?.referralCodeLocked !== true && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-10 px-3 rounded-2xl text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-900/10 transition inline-flex items-center gap-1.5"
                    onClick={() => setCustomizeDialogOpen(true)}
                  >
                    <Settings2 className="w-4 h-4" />
                    Customize
                  </Button>
                )}
              </div>
            )}

            {/* V2 Stats row — Total earned + Active referrals.
                Replaces the old TIERED stats (tier progress, per-tier count, next tier bar). */}
            <div className="grid grid-cols-2 gap-3">
              <div className="p-4 rounded-2xl bg-emerald-50/50 dark:bg-emerald-900/5 border border-emerald-100 dark:border-emerald-900/20">
                <p className="text-[10px] font-black uppercase tracking-[0.3em] text-slate-400">
                  Total earned
                </p>
                <p className="mt-2 text-lg font-black text-emerald-700 dark:text-emerald-300">
                  ${((referralStats?.totalEarned || 0) + (referralStats?.pendingReward || 0)).toFixed(2)}
                </p>
                {referralStats?.pendingReward > 0 && (
                  <p className="text-[10px] text-slate-500 mt-1">
                    ${Number(referralStats.pendingReward).toFixed(2)} pending
                  </p>
                )}
              </div>
              <div className="p-4 rounded-2xl bg-emerald-50/50 dark:bg-emerald-900/5 border border-emerald-100 dark:border-emerald-900/20">
                <p className="text-[10px] font-black uppercase tracking-[0.3em] text-slate-400">
                  Successful referrals
                </p>
                <p className="mt-2 text-lg font-black text-emerald-700 dark:text-emerald-300">
                  {referralStats?.successfulReferrals ?? 0}
                </p>
                <p className="text-[10px] text-slate-500 mt-1">
                  {referralStats?.activeReferrals ?? 0} active · {referralStats?.expiredReferrals ?? 0} expired
                </p>
              </div>
            </div>

            {/* OLD TIERED STATS (commented out per V2 spec — can revert if needed):
            <div className="grid grid-cols-2 gap-3">
              <div className="p-4 rounded-2xl bg-emerald-50/50 dark:bg-emerald-900/5 border border-emerald-100 dark:border-emerald-900/20">
                <p className="text-[10px] font-black uppercase tracking-[0.3em] text-slate-400">
                  Total earned
                </p>
                <p className="mt-2 text-lg font-black text-emerald-700 dark:text-emerald-300">
                  ${((referralStats?.totalEarned || 0) + (referralStats?.pendingReward || 0)).toFixed(2)}
                </p>
                {referralStats?.pendingReward > 0 && (
                  <p className="text-[10px] text-slate-500 mt-1">
                    ${Number(referralStats.pendingReward).toFixed(2)} pending
                  </p>
                )}
              </div>
              <div className="p-4 rounded-2xl bg-emerald-50/50 dark:bg-emerald-900/5 border border-emerald-100 dark:border-emerald-900/20">
                <p className="text-[10px] font-black uppercase tracking-[0.3em] text-slate-400">
                  Successful referrals
                </p>
                <p className="mt-2 text-lg font-black text-emerald-700 dark:text-emerald-300">
                  {referralStats?.successfulReferrals ?? 0}
                  <span className="text-sm font-bold text-slate-400 ml-1">
                    / {referralStats?.threshold ?? referralConfig.referralThreshold} per tier
                  </span>
                </p>
                {typeof referralStats?.nextTierProgress === 'number' && (
                  <p className="text-[10px] text-slate-500 mt-1">
                    {referralStats.nextTierProgress}% to next tier · need {referralStats?.nextTierReferralsNeeded ?? 0} more
                  </p>
                )}
              </div>
            </div>

            {/* Tier progress bar — shows progress toward the next tier payout */}
            {/* OLD (commented out per V2 spec):
            {typeof referralStats?.nextTierProgress === 'number' && (
              <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-emerald-500 transition-all duration-500"
                  style={{ width: `${Math.min(100, Math.max(0, referralStats.nextTierProgress))}%` }}
                />
              </div>
            )}
            */}

            {/* Primary share button — hidden when program is paused
                (fail-closed: also hidden while config is still loading) */}
            {referralConfigLoading ? (
              <div className="w-full py-4 rounded-2xl bg-slate-50 dark:bg-slate-900/40 border border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 text-center text-sm font-bold">
                Checking referral program status…
              </div>
            ) : referralConfig.isActive ? (
              <Button
                onClick={openReferralDialog}
                className="w-full py-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white hover:shadow-xl hover:shadow-emerald-600/20 transition inline-flex items-center justify-center gap-2 font-extrabold"
              >
                <Gift className="w-4 h-4" />
                Refer a Friend
                <ArrowForward className="w-4 h-4" />
              </Button>
            ) : (
              <div className="w-full py-4 rounded-2xl bg-amber-50 dark:bg-amber-900/10 border border-amber-200 dark:border-amber-900/30 text-amber-900 dark:text-amber-200 text-center text-sm font-bold flex items-center justify-center gap-2">
                <Info className="w-4 h-4" />
                Referral program paused — your accrued rewards remain yours
              </div>
            )}
          </CardContent>
        </Card>

        {/* ═══════════════════════════════════════════════════════
            2b. Your referral progress (if THIS driver was referred)
            V3: "show both sides live progress" — the referred driver
            sees their own deliveries-vs-target and days remaining.
        ═══════════════════════════════════════════════════════ */}
        {referredStatus && referredStatus.referralCode && (
          <Card className="border-primary/20 bg-primary/[0.03] dark:bg-primary/[0.05] shadow-lg">
            <CardContent className="p-5 flex items-start gap-3">
              <div className="w-10 h-10 rounded-2xl bg-primary/10 flex items-center justify-center flex-shrink-0">
                <Gift className="w-5 h-5 text-primary" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-black">
                  Referred by {referredStatus.referrerName || 'a 101drivers user'}
                </p>
                {referredStatus.expiredUnpaid ? (
                  <p className="text-xs font-semibold text-red-600 dark:text-red-400 mt-1">
                    The {referredStatus.triggerCount ?? 5}-delivery window closed before the target was
                    reached — this referral expired without a payout.
                  </p>
                ) : referredStatus.status === 'REWARD_PAID' ? (
                  <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 mt-1">
                    Referral complete — the reward has been paid out.
                  </p>
                ) : (
                  <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mt-1">
                    {referredStatus.completedPaidDeliveries ?? 0} of{' '}
                    {referredStatus.triggerCount ?? referralConfig.triggerCount} paid deliveries completed
                    {typeof referredStatus.daysRemaining === 'number' &&
                      ` · ${referredStatus.daysRemaining} day${referredStatus.daysRemaining === 1 ? '' : 's'} remaining`}
                  </p>
                )}
              </div>
            </CardContent>
          </Card>
        )}

        {/* ═══════════════════════════════════════════════════════
            3. Referral History
        ═══════════════════════════════════════════════════════ */}
        <Card className="border-slate-200 dark:border-slate-800 shadow-lg overflow-hidden">
          <CardHeader className="border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="w-11 h-11 rounded-2xl bg-primary/10 flex items-center justify-center flex-shrink-0">
                  <Users className="w-5 h-5 text-primary" />
                </div>
                <div>
                  <CardTitle className="text-lg font-black">Referral History</CardTitle>
                  <CardDescription className="text-sm mt-1">
                    Track who you&apos;ve referred and their progress
                  </CardDescription>
                </div>
              </div>
              {referrals.length > 0 && (
                <Badge
                  variant="outline"
                  className="bg-slate-100 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 chip"
                >
                  {referrals.length} referral{referrals.length !== 1 ? 's' : ''}
                </Badge>
              )}
            </div>
          </CardHeader>

          <CardContent className="p-0">
            {referrals.length === 0 ? (
              <div className="py-12 px-6 text-center">
                <Users className="w-12 h-12 mx-auto text-slate-300 dark:text-slate-600 mb-3" />
                <p className="text-sm font-semibold text-slate-500 dark:text-slate-400">
                  No referrals yet. Share your code to start earning!
                </p>
              </div>
            ) : (
              <div className="max-h-96 overflow-y-auto custom-scrollbar">
                <Table>
                  <TableHeader>
                    <TableRow className="border-slate-200 dark:border-slate-800">
                      <TableHead className="text-[10px] font-black uppercase tracking-[0.3em] text-slate-400">
                        Name
                      </TableHead>
                      <TableHead className="text-[10px] font-black uppercase tracking-[0.3em] text-slate-400">
                        Status
                      </TableHead>
                      <TableHead className="text-[10px] font-black uppercase tracking-[0.3em] text-slate-400 text-right">
                        Date
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {referrals.map((ref: any) => (
                      <TableRow key={ref.id} className="hover:bg-primary/5 transition">
                        <TableCell className="py-4 pr-4">
                          <div className="flex items-center gap-3">
                            <div className="w-9 h-9 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center flex-shrink-0">
                              <User className="w-4 h-4 text-slate-500 dark:text-slate-400" />
                            </div>
                            <span className="text-sm font-semibold text-slate-900 dark:text-white truncate max-w-[180px]">
                              {ref.referredDriver?.user?.fullName || ref.referredEmail || 'Unknown'}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell className="py-4 pr-4">
                          {getReferralStatusBadge(ref)}
                        </TableCell>
                        <TableCell className="py-4 pr-0 text-right text-sm text-slate-500 dark:text-slate-400">
                          {ref.createdAt
                            ? new Date(ref.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
                            : '—'}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>

        {/* ═══════════════════════════════════════════════════════
            4. Earnings / Balance
        ═══════════════════════════════════════════════════════ */}
        <Card className="border-slate-200 dark:border-slate-800 shadow-lg relative overflow-hidden">
          <div className="absolute -top-10 -right-10 w-44 h-44 bg-primary/15 rounded-full blur-3xl"></div>
          <CardContent className="relative z-10 p-6 sm:p-7">
            <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-6">
              <div>
                <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-primary/10 text-slate-900 border border-primary/25 w-fit">
                  <Verified className="w-3.5 h-3.5 text-primary" />
                  <span className="text-[10px] font-extrabold uppercase tracking-widest text-slate-700 dark:text-slate-200">
                    Earnings • CA MVP
                  </span>
                </div>

                <h1 className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-white mt-4">
                  Available balance
                </h1>
                <p className="text-sm text-slate-600 dark:text-slate-400 mt-2">
                  Earnings from completed deliveries. Your balance is transferred automatically{cadenceClause}.
                </p>
              </div>

              <div className="text-left sm:text-right">
                <p className="text-4xl font-black text-primary">
                  ${wallet.availableBalance.toFixed(2)}
                </p>
                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mt-1">
                  Transfers weekly
                </p>
              </div>
            </div>

            <div className="relative z-10 mt-6 grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <p className="text-[10px] font-black uppercase tracking-[0.3em] text-slate-400">Pending</p>
                <p className="mt-2 text-lg font-black text-slate-900 dark:text-white">
                  ${wallet.pending.toFixed(2)}
                </p>
                <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-400">Awaiting completion</p>
              </div>

              <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <p className="text-[10px] font-black uppercase tracking-[0.3em] text-slate-400">This week</p>
                <p className="mt-2 text-lg font-black text-slate-900 dark:text-white">
                  ${wallet.thisWeek.toFixed(2)}
                </p>
                <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-400">Completed jobs</p>
              </div>

              <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <p className="text-[10px] font-black uppercase tracking-[0.3em] text-slate-400">YTD</p>
                <p className="mt-2 text-lg font-black text-slate-900 dark:text-white">
                  ${wallet.ytd.toFixed(2)}
                </p>
                <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-400">Total earnings</p>
              </div>
            </div>

            {payoutConfig.driverCashoutEnabled ? (
              <>
                <div className="relative z-10 mt-6 flex flex-col sm:flex-row gap-3">
                  <Button
                    onClick={handleFreeWithdrawal}
                    disabled={wallet.availableBalance < 50 || freeWithdrawalMutation.isPending}
                    className="flex-1 h-12 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-sm disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {freeWithdrawalMutation.isPending ? (
                      <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    ) : (
                      <Banknote className="w-4 h-4 mr-2" />
                    )}
                    Withdraw Free
                    <span className="ml-2 text-[10px] font-medium opacity-75">1-2 business days</span>
                  </Button>
                </div>

                {wallet.availableBalance > 0 && wallet.availableBalance < 50 && (
                  <div className="relative z-10 mt-3 flex items-start gap-2 px-4 py-3 rounded-xl bg-amber-50 dark:bg-amber-900/10 border border-amber-200 dark:border-amber-800/40">
                    <Info className="w-4 h-4 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
                    <p className="text-xs text-amber-700 dark:text-amber-300">
                      Free withdrawal requires a minimum balance of $50.00.
                    </p>
                  </div>
                )}
              </>
            ) : (
              <div className="relative z-10 mt-6 flex items-start gap-2 px-4 py-3 rounded-xl bg-emerald-50 dark:bg-emerald-900/10 border border-emerald-200 dark:border-emerald-800/40">
                <Schedule className="w-4 h-4 text-emerald-600 dark:text-emerald-400 flex-shrink-0 mt-0.5" />
                <p className="text-xs text-emerald-700 dark:text-emerald-300">
                  <span className="font-bold">Automatic payouts.</span> Your full balance is transferred to your connected account weekly on Mondays. No action needed.
                </p>
              </div>
            )}

            <div className="relative z-10 mt-4 flex items-center gap-2">
              <Link
                to="#payouts"
                className="py-3 px-5 rounded-2xl font-extrabold bg-white dark:bg-slate-950 text-slate-900 dark:text-white border border-slate-200 dark:border-slate-800 hover:bg-primary/5 transition inline-flex items-center gap-2 text-sm"
              >
                View payout history
                <ReceiptLong className="w-4 h-4 text-primary" />
              </Link>
            </div>

            <div className="relative z-10 mt-5 flex gap-2 flex-wrap">
              <Badge variant="outline" className="chip bg-slate-50 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200">
                <Mail className="w-3.5 h-3.5 text-primary mr-1" />
                Email-first updates
              </Badge>
              <Badge variant="outline" className="chip bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200">
                <Schedule className="w-3.5 h-3.5 text-primary mr-1" />
                Policy-controlled timing
              </Badge>
            </div>
          </CardContent>
        </Card>

        {/* Payout Method card (bank form for the Wise CSV rail) — kept as
            pre-retirement: commented out, ready to enable if the owner
            re-activates the in-app bank details flow. */}
        {/* <Card className="border-slate-200 dark:border-slate-800 shadow-lg">
          <CardHeader>
            <div className="flex items-start justify-between gap-4">
              <div>
                <CardTitle className="text-lg font-black">Payout method</CardTitle>
                <CardDescription className="text-sm mt-1">
                  Add your preferred payout destination. This is verified and stored securely.
                </CardDescription>
              </div>
              <Badge variant="outline" className={cn(
                'chip',
                bankAccountData
                  ? 'bg-emerald-50 dark:bg-emerald-900/10 border-emerald-100 dark:border-emerald-900/30 text-emerald-900 dark:text-emerald-200'
                  : 'bg-amber-50 dark:bg-amber-900/10 border-amber-100 dark:border-amber-900/30 text-amber-900 dark:text-amber-200',
              )}>
                <Info className="w-3.5 h-3.5 mr-1" />
                {bankAccountData ? 'Connected' : 'Not connected'}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label className="text-xs font-black uppercase tracking-widest text-slate-500">
                  Payout Type
                </Label>
                <Select
                  value={payoutType}
                  onValueChange={setPayoutType}
                >
                  <SelectTrigger className="h-12 rounded-2xl border-slate-200 dark:border-slate-700 dark:bg-slate-800/40">
                    <SelectValue placeholder="Select type" />
                  </SelectTrigger>
                  <SelectContent>
                    {payoutTypeOptions.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label className="text-xs font-black uppercase tracking-widest text-slate-500">
                  Account holder name
                </Label>
                <Input
                  value={accountHolder}
                  onChange={(e) => setAccountHolder(e.target.value)}
                  placeholder="Your full name"
                  className="h-12 rounded-2xl border-slate-200 dark:border-slate-700 dark:bg-slate-800/40 text-sm"
                />
              </div>

              <div className="space-y-2">
                <Label className="text-xs font-black uppercase tracking-widest text-slate-500">
                  Routing number
                </Label>
                <Input
                  value={routingNumber}
                  onChange={(e) => setRoutingNumber(e.target.value)}
                  placeholder="•••••••••"
                  className="h-12 rounded-2xl border-slate-200 dark:border-slate-700 dark:bg-slate-800/40 text-sm"
                />
              </div>

              <div className="space-y-2">
                <Label className="text-xs font-black uppercase tracking-widest text-slate-500">
                  Account number
                </Label>
                <Input
                  value={accountNumber}
                  onChange={(e) => setAccountNumber(e.target.value)}
                  placeholder="••••••••••••"
                  className="h-12 rounded-2xl border-slate-200 dark:border-slate-700 dark:bg-slate-800/40 text-sm"
                />
              </div>
            </div>

            <Button
              onClick={handleSavePayoutMethod}
              className="w-full py-4 rounded-2xl lime-btn hover:shadow-xl hover:shadow-primary/20 transition inline-flex items-center justify-center gap-2"
            >
              Save payout method
              <Check className="w-4 h-4" />
            </Button>

            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              For security, banking details are tokenized and verified before use.
            </p>
          </CardContent>
        </Card> */}

        {/* ═══════════════════════════════════════════════════════
            6. Stripe Connect — Fast Payouts
        ═══════════════════════════════════════════════════════ */}
        <Card className="border-slate-200 dark:border-slate-800 shadow-lg">
          <CardHeader>
            <div className="flex items-start justify-between gap-4">
              <div>
                <CardTitle className="text-lg font-black">Weekly payouts</CardTitle>
                <CardDescription className="text-sm mt-1">
                  {connectStatus?.setupComplete
                    ? 'Your Stripe account is connected. Weekly payouts are active.'
                    : 'Connect your Stripe account to receive your automatic weekly payouts.'}
                </CardDescription>
              </div>
              {connectStatus?.setupComplete ? (
                <Badge variant="outline" className="bg-emerald-50 dark:bg-emerald-900/10 border-emerald-100 dark:border-emerald-900/30 text-emerald-900 dark:text-emerald-200 chip">
                  <CheckCircle className="w-3.5 h-3.5 mr-1" />
                  Connected
                </Badge>
              ) : (
                <Badge variant="outline" className="bg-amber-50 dark:bg-amber-900/10 border-amber-100 dark:border-amber-900/30 text-amber-900 dark:text-amber-200 chip">
                  <AlertCircle className="w-3.5 h-3.5 mr-1" />
                  Not connected
                </Badge>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {connectStatus?.setupComplete && connectStatus?.nameMatchesProfile === false && (
              <div className="rounded-2xl border border-amber-200 dark:border-amber-800/40 bg-amber-50 dark:bg-amber-900/10 p-4">
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 text-amber-500" />
                  <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                    Name mismatch: Stripe vs. our database
                  </p>
                </div>
                <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1">
                  The name you entered on Stripe (“{connectStatus?.nameOnStripe || '—'}”) is different from
                  the name we have in our database (“{connectStatus?.profileName || '—'}”). Your payouts
                  still go to your verified bank account, but your name on Stripe should be your legal
                  name — the one on your government ID — otherwise Stripe may pause payouts for identity
                  checks and your year-end tax form won&apos;t match.
                </p>
                <Button
                  onClick={requestStripeOnboarding}
                  variant="outline"
                  size="sm"
                  className="mt-2 rounded-xl border-amber-300 dark:border-amber-700 text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/20 font-bold"
                >
                  <ExternalLink className="w-3.5 h-3.5 mr-1" />
                  Fix my name at Stripe
                </Button>
              </div>
            )}
            {connectStatus?.setupComplete ? (
              <div className="space-y-3">
                <div className="rounded-2xl border border-emerald-200 dark:border-emerald-800/40 bg-emerald-50 dark:bg-emerald-900/10 p-4">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="h-5 w-5 text-emerald-600" />
                    <p className="font-bold text-emerald-700 dark:text-emerald-300">Payouts are active</p>
                  </div>
                  <p className="text-xs text-emerald-600 dark:text-emerald-400 mt-1">
                    Your balance is automatically transferred to your connected account on the configured schedule{cadenceClause}.
                  </p>
                </div>
                {/* ── Update / change bank account ──
                    Even when onboarding is complete, the driver may need to:
                      - Change their bank account
                      - Update their personal details
                      - Fix a deactivated account
                    Stripe's accountLinks.create works on existing accounts,
                    so the same onboarding endpoint handles both initial setup
                    and updates. The button opens Stripe's hosted portal
                    where the driver can edit their bank details. */}
                <Button
                  onClick={requestStripeOnboarding}
                  disabled={connectOnboardingMutation.isPending || !user?.profileId}
                  variant="outline"
                  className="w-full py-3 rounded-2xl border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition inline-flex items-center justify-center gap-2 font-bold text-sm"
                >
                  {connectOnboardingMutation.isPending ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <ExternalLink className="w-4 h-4" />
                  )}
                  {connectOnboardingMutation.isPending ? 'Loading...' : 'Update bank account or details'}
                </Button>
                <p className="text-[11px] text-slate-400 dark:text-slate-500 text-center">
                  Opens Stripe&apos;s secure portal where you can change your bank account, update your address, or edit your personal details.
                </p>
              </div>
            ) : (
              <>
                <div className="rounded-2xl border border-amber-200 dark:border-amber-800/40 bg-amber-50 dark:bg-amber-900/10 p-4">
                  <div className="flex items-center gap-2">
                    <Info className="h-4 w-4 text-amber-500" />
                    <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                      Set up Stripe Connect to receive payouts
                    </p>
                  </div>
                  <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1">
                    You&apos;ll be redirected to Stripe to verify your identity and link your bank account. This only takes a few minutes.
                  </p>
                </div>
                <Button
                  onClick={requestStripeOnboarding}
                  disabled={connectOnboardingMutation.isPending || !user?.profileId}
                  className="w-full py-4 rounded-2xl lime-btn hover:shadow-xl hover:shadow-primary/20 transition inline-flex items-center justify-center gap-2"
                >
                  {connectOnboardingMutation.isPending ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <ExternalLink className="w-4 h-4" />
                  )}
                  {connectOnboardingMutation.isPending ? 'Loading...' : 'Set up payouts with Stripe'}
                </Button>
              </>
            )}
          </CardContent>
        </Card>

        {/* ═══════════════════════════════════════════════════════
            7. Payout History
        ═══════════════════════════════════════════════════════ */}
        <Card id="payouts" className="border-slate-200 dark:border-slate-800 shadow-lg overflow-hidden">
          <CardHeader className="border-b border-slate-100 dark:border-slate-800">
            <CardTitle className="text-lg font-black">Payout history</CardTitle>
            <CardDescription className="text-sm mt-1">
              Recent payouts and status.
            </CardDescription>
          </CardHeader>

          <CardContent className="p-6 sm:p-7">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="border-slate-200 dark:border-slate-800">
                    <TableHead className="text-[10px] font-black uppercase tracking-[0.3em] text-slate-400">
                      Date
                    </TableHead>
                    <TableHead className="text-[10px] font-black uppercase tracking-[0.3em] text-slate-400">
                      Amount
                    </TableHead>
                    <TableHead className="text-[10px] font-black uppercase tracking-[0.3em] text-slate-400">
                      Method
                    </TableHead>
                    <TableHead className="text-[10px] font-black uppercase tracking-[0.3em] text-slate-400">
                      Status
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {wallet.payouts.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={4} className="py-8 text-center text-sm text-slate-500 dark:text-slate-400">
                        No payouts yet. Your first one lands Monday morning.
                      </TableCell>
                    </TableRow>
                  ) : (
                    wallet.payouts.map((item, index) => (
                      <TableRow key={index} className="hover:bg-primary/5 transition">
                        <TableCell className="py-4 pr-4 text-slate-600 dark:text-slate-400">
                          {item.date}
                        </TableCell>
                        <TableCell className="py-4 pr-4 font-extrabold text-slate-900 dark:text-white">
                          ${item.amount.toFixed(2)}
                        </TableCell>
                        <TableCell className="py-4 pr-4 text-slate-600 dark:text-slate-400">
                          {item.method}
                        </TableCell>
                        <TableCell className="py-4 pr-0">
                          <StatusBadge
                            status={item.status.label}
                            color={item.status.color}
                            icon={item.status.icon}
                          />
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>

            <p className="mt-5 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              Payouts are linked to payment events, refunds/chargebacks, and dispute outcomes.
            </p>
          </CardContent>
        </Card>

        {/* ═══════════════════════════════════════════════════════
            8. Help / Policy
        ═══════════════════════════════════════════════════════ */}
        <Card className="border-slate-200 dark:border-slate-800 shadow-lg">
          <CardContent className="p-6 sm:p-7">
            <Alert className="bg-amber-50 dark:bg-amber-900/10 border-amber-200 dark:border-amber-900/30">
              <Info className="h-4 w-4 text-amber-500" />
              <AlertTitle className="text-amber-900 dark:text-amber-200 text-sm font-extrabold">
                Important
              </AlertTitle>
              <AlertDescription className="text-amber-900/80 dark:text-amber-200/80 text-xs mt-1">
                Payout timing and holds depend on Admin payment policy, dispute status, and compliance proof completion.
              </AlertDescription>
            </Alert>

            {/* <div className="mt-5 flex flex-col sm:flex-row gap-3">
              <Link
                to="/driver-inbox"
                className="flex-1 py-4 rounded-2xl font-extrabold bg-white dark:bg-slate-950 text-slate-900 dark:text-white border border-slate-200 dark:border-slate-800 hover:bg-primary/5 transition inline-flex items-center justify-center gap-2"
              >
                Go to inbox
                <Inbox className="w-4 h-4 text-primary" />
              </Link>
              <Link
                to="/driver/menu"
                className="flex-1 py-4 rounded-2xl font-extrabold bg-slate-900 text-white dark:bg-white dark:text-slate-950 hover:opacity-90 transition inline-flex items-center justify-center gap-2"
              >
                Back to menu
                <ArrowForward className="w-4 h-4" />
              </Link>
            </div> */}
          </CardContent>
        </Card>
      </main>

      {/* ═══════════════════════════════════════════════════════
          Referral Share Dialog with Celebration Effect
      ═══════════════════════════════════════════════════════ */}
      <Dialog open={referralDialogOpen} onOpenChange={(open) => { if (!open) closeReferralDialog() }}>
        <DialogContent className="sm:max-w-md rounded-3xl p-0 overflow-hidden border-emerald-200 dark:border-emerald-800/40">
          <ConfettiBurst />

          <div className="relative z-20 bg-white dark:bg-slate-950 p-6 sm:p-8 flex flex-col items-center text-center space-y-5">
            {/* Profile photo in circle */}
            <div className="relative">
              <div className="w-20 h-20 rounded-full border-4 border-emerald-400 shadow-lg shadow-emerald-500/30 overflow-hidden bg-gradient-to-br from-emerald-100 to-emerald-200 dark:from-emerald-900/40 dark:to-emerald-800/40 flex items-center justify-center">
                {driverProfile?.profilePhotoUrl ? (
                  <img
                    src={driverProfile.profilePhotoUrl}
                    alt={driverProfile.fullName || 'Driver'}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span className="text-2xl font-black text-emerald-700 dark:text-emerald-300">
                    {driverProfile?.fullName ? getInitials(driverProfile.fullName) : '?'}
                  </span>
                )}
              </div>
              {/* Animated badge ring */}
              <div className="absolute -inset-1 rounded-full border-2 border-emerald-300 dark:border-emerald-600 animate-ping opacity-40"></div>
            </div>

            {/* Party popper icon */}
            <div className="flex items-center gap-1">
              <PartyPopper className="w-6 h-6 text-amber-500" />
              <PartyPopper className="w-5 h-5 text-emerald-500 -rotate-12" />
              <PartyPopper className="w-6 h-6 text-blue-500 rotate-12" />
            </div>

            {/* Reward amount — V2: $50 bonus per referred driver on 5th delivery */}
            <div>
              <div className="text-4xl font-black bg-gradient-to-r from-emerald-600 via-emerald-500 to-teal-500 bg-clip-text text-transparent">
                ${referralConfig.referredRewardAmount ?? 50}
              </div>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                Bonus for each driver you refer who completes {referralConfig.requiredDeliveries ?? 5} paid deliveries
              </p>
            </div>

            {/* Divider */}
            <div className="w-full h-px bg-gradient-to-r from-transparent via-emerald-200 dark:via-emerald-800 to-transparent"></div>

            {/* Referral link */}
            <div className="w-full space-y-2">
              <DialogHeader>
                <DialogTitle className="text-base font-bold text-slate-900 dark:text-white">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 inline mr-1.5 -mt-0.5" />
                  Link copied to clipboard!
                </DialogTitle>
                <DialogDescription className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
                  {(() => {
                    const triggerCount = referralConfig.requiredDeliveries ?? 5
                    const bonusAmount = referralConfig.referredRewardAmount ?? 50
                    return `Share this link with friends. When they sign up as a driver and complete ${triggerCount} paid deliveries, you earn $${bonusAmount}!`
                  })()}
                </DialogDescription>
              </DialogHeader>

              <div className="mt-3 p-3 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 break-all">
                <p className="text-xs font-mono font-semibold text-slate-700 dark:text-slate-300 select-all">
                  {shareUrl}
                </p>
              </div>

              {/* V2: QR code for in-person sharing + printing */}
              <div className="flex flex-col items-center gap-2 mt-2">
                <div className="p-3 bg-white rounded-2xl border-2 border-emerald-100 dark:border-emerald-900/30 shadow-sm">
                  <QRCodeSVG
                    value={shareUrl}
                    size={160}
                    level="M"
                    fgColor="#065f46"
                    bgColor="#ffffff"
                  />
                </div>
                <p className="text-[10px] text-slate-400">
                  Scan or print to share in person
                </p>
              </div>
            </div>

            {/* Dismiss button */}
            <DialogFooter className="w-full sm:justify-center">
              <Button
                onClick={closeReferralDialog}
                className="w-full py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold transition inline-flex items-center justify-center gap-2"
              >
                <CheckCircle2 className="w-4 h-4" />
                Got it!
                <span className="text-xs font-semibold opacity-70 ml-1">
                  (auto-closes in {countdown}s)
                </span>
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      {/* Customize Code Dialog */}
      <CustomizeCodeDialog
        open={customizeDialogOpen}
        onOpenChange={setCustomizeDialogOpen}
        currentCode={referralCode}
        referrerType="DRIVER"
        onSuccess={() => {
          // Refetch the code so the wallet shows the new code
          window.location.reload()
        }}
      />

      {/* Pre-Stripe onboarding briefing (Task 122) */}
      <StripeOnboardingBriefingDialog
        open={stripeBriefingOpen}
        onOpenChange={setStripeBriefingOpen}
        onConfirm={confirmStripeOnboarding}
        confirmPending={connectOnboardingMutation.isPending}
      />
    </div>
  )
}