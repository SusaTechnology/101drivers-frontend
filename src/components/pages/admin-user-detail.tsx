// components/pages/admin-user-detail.tsx
// Admin User Detail Page - Real API Integration
import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  LogOut,
  History,
  Bell,
  Shield,
  AlertCircle,
  User,
  Truck,
  Store,
  Calendar,
  Clock,
  Mail,
  Phone,
  MapPin,
  Settings,
  Ban,
  CheckCircle,
  XCircle,
  Eye,
  EyeOff,
  FileText,
  Activity,
  Map,
  DollarSign,
  Star,
  Users,
  Package,
  AlertTriangle,
  RefreshCw,
  Edit,
  Gift,
  Save,
  XIcon,
  Send,
  Camera,
  ShieldCheck,
  CalendarDays,
  Home,
  CreditCard,
  Trash2,
  ArrowLeftRight,
  PauseCircle,
  CalendarClock,
  Info,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { PhotoDialog, usePhotoUpload, downloadImageAsFile } from '@/components/ui/photo-dialog';
import { CustomerPricingCard } from '@/components/admin/CustomerPricingCard';
import PostpaidBillingCard from '@/components/admin/PostpaidBillingCard';
import { BillingSwitchDialog, type SwitchEligibility } from '@/components/admin/BillingSwitchDialog';
import {
  useAdminUserDetail,
  useApproveCustomer,
  useRejectCustomer,
  useSuspendCustomer,
  useUnsuspendCustomer,
  useApproveDriver,
  useRejectDriver,
  useSuspendDriver,
  useUnsuspendDriver,
  useHoldDriver,
  useReleaseDriverHold,
  useInviteDriver,
  useResendInviteDriver,
  useRequestDriverMeeting,
  useAdminUpdateUser,
  useDeleteUser,
  useSaveDriverInternalNotes,
  getActorUserId,
} from '@/hooks/useAdminUsers';
import { useDataQuery, useDataMutation } from '@/lib/tanstack/dataQuery';
import {
  USER_ROLE_LABELS,
  CUSTOMER_TYPE_LABELS,
  CUSTOMER_APPROVAL_STATUS_LABELS,
  DRIVER_STATUS_LABELS,
  getUserRoleColor,
  getCustomerApprovalStatusColor,
  getDriverStatusColor,
  formatDate,
  formatDateUTC,
  formatDateTime,
  getInitials,
} from '@/types/users';
import type { AdminUserDetail, AdminUpdateUserRequest, AdminInviteStatus, AdminAction } from '@/types/users';
import { RequestMeetingDialog } from '@/components/shared/RequestMeetingDialog';
import { effectiveAdminStatus } from '@/lib/adminStatus';
import { ServiceAreaBadge } from '@/components/admin/ServiceAreaBadge';

// ==================== SCHEMAS ====================

const suspendSchema = z.object({
  reason: z.string().min(1, 'Reason is required'),
});

const rejectSchema = z.object({
  reason: z.string().min(1, 'Reason is required'),
});

// Hold is deliberately low-friction: the reason is OPTIONAL (the audit log
// records who/when regardless; the reason just gives future context).
const holdSchema = z.object({
  reason: z.string().optional(),
});

const editUserSchema = z.object({
  email: z.string().email('Invalid email').optional(),
  username: z.string().min(3, 'Username must be at least 3 characters').optional(),
  fullName: z.string().min(1, 'Full name is required').optional(),
  phone: z.string().optional(),
});

const editCustomerSchema = z.object({
  phone: z.string().optional(),
  contactName: z.string().optional(),
  contactEmail: z.string().email('Invalid email').optional().or(z.literal('')),
  contactPhone: z.string().optional(),
  defaultPickupId: z.string().optional(),
  postpaidEnabled: z.boolean().optional(),
});

const editDriverSchema = z.object({
  phone: z.string().optional(),
  profilePhotoUrl: z.string().url('Invalid URL').optional().or(z.literal('')),
  selfiePhotoUrl: z.string().url('Invalid URL').optional().or(z.literal('')),
  residentialZip: z.string()
    .regex(/^\d{5}$/, 'Enter a valid 5-digit ZIP code')
    .optional()
    .or(z.literal('')),
  preferredRadius: z.string().optional(),
});

type SuspendFormData = z.infer<typeof suspendSchema>;
type RejectFormData = z.infer<typeof rejectSchema>;
type HoldFormData = z.infer<typeof holdSchema>;
type EditUserFormData = z.infer<typeof editUserSchema>;
type EditCustomerFormData = z.infer<typeof editCustomerSchema>;
type EditDriverFormData = z.infer<typeof editDriverSchema>;

// ==================== PROPS ====================

interface AdminUserDetailPageProps {
  userId: string;
}

// ==================== HELPER COMPONENTS ====================

function StatusBadge({
  status,
  color = 'slate',
  icon: Icon,
  className,
}: {
  status: string;
  color?: string;
  icon?: React.ComponentType<{ className?: string }>;
  className?: string;
}) {
  const colors: Record<string, string> = {
    emerald: 'bg-emerald-50 dark:bg-emerald-900/10 border-emerald-100 dark:border-emerald-900/30 text-emerald-900 dark:text-emerald-200',
    amber: 'bg-amber-50 dark:bg-amber-900/10 border-amber-100 dark:border-amber-900/30 text-amber-900 dark:text-amber-200',
    rose: 'bg-rose-50 dark:bg-rose-900/10 border-rose-100 dark:border-rose-900/30 text-rose-900 dark:text-rose-200',
    slate: 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200',
    indigo: 'bg-indigo-50 dark:bg-indigo-900/10 border-indigo-100 dark:border-indigo-900/30 text-indigo-900 dark:text-indigo-200',
    primary: 'bg-primary/10 border-primary/25 text-primary-foreground',
    sky: 'bg-sky-50 dark:bg-sky-900/10 border-sky-100 dark:border-sky-900/30 text-sky-900 dark:text-sky-200',
    violet: 'bg-violet-50 dark:bg-violet-900/10 border-violet-100 dark:border-violet-900/30 text-violet-900 dark:text-violet-200',
  };

  const StatusIcon = Icon || CheckCircle;

  return (
    <Badge
      variant="outline"
      className={cn(
        'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-black uppercase tracking-widest border',
        colors[color] || colors.slate,
        className
      )}
    >
      <StatusIcon className="w-3.5 h-3.5" />
      {status}
    </Badge>
  );
}

// Admin lifecycle badge — same statuses and login rules as the Users
// list: only verified, enabled admins read Active; pending / expired /
// disabled admins cannot sign in.
function AdminLifecycleBadge({ status }: { status: AdminInviteStatus }) {
  if (status === 'ACTIVE') {
    return <StatusBadge status="Active" color="emerald" icon={CheckCircle} />;
  }
  if (status === 'PENDING_INVITE') {
    return <StatusBadge status="Pending invite" color="amber" icon={Send} />;
  }
  if (status === 'INVITE_EXPIRED') {
    return <StatusBadge status="Invitation expired" color="rose" icon={Clock} />;
  }
  return <StatusBadge status="Disabled" color="rose" icon={Ban} />;
}

function PillBadge({
  children,
  icon: Icon,
  color = 'slate',
}: {
  children: React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  color?: string;
}) {
  const colors: Record<string, string> = {
    slate: 'bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200',
    amber: 'bg-amber-50 dark:bg-amber-900/10 border-amber-100 dark:border-amber-900/30 text-amber-900 dark:text-amber-200',
    indigo: 'bg-indigo-50 dark:bg-indigo-900/10 border-indigo-100 dark:border-indigo-900/30 text-indigo-900 dark:text-indigo-200',
    emerald: 'bg-emerald-50 dark:bg-emerald-900/10 border-emerald-100 dark:border-emerald-900/30 text-emerald-900 dark:text-emerald-200',
    sky: 'bg-sky-50 dark:bg-sky-900/10 border-sky-100 dark:border-sky-900/30 text-sky-900 dark:text-sky-200',
  };

  return (
    <span
      className={cn(
        'inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-[11px] font-black uppercase tracking-widest border',
        colors[color] || colors.slate
      )}
    >
      {Icon && <Icon className="w-4 h-4" />}
      {children}
    </span>
  );
}

function KpiCard({
  label,
  value,
  subtitle,
  icon: Icon,
}: {
  label: string;
  value: string | number;
  subtitle?: string;
  icon?: React.ComponentType<{ className?: string }>;
}) {
  return (
    <div className="bg-slate-50 dark:bg-slate-950 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
      <div className="text-[10px] font-black uppercase tracking-[0.3em] text-slate-400 flex items-center gap-1.5">
        {Icon && <Icon className="w-3.5 h-3.5" />}
        {label}
      </div>
      <div className="mt-2 text-xl font-black text-slate-900 dark:text-white font-mono">
        {value}
      </div>
      {subtitle && (
        <div className="mt-1 text-xs text-slate-600 dark:text-slate-400">{subtitle}</div>
      )}
    </div>
  );
}

/**
 * Human label for an audit-trail row. Most actions map 1:1 to their enum
 * (DRIVER_APPROVE → "Driver approved"). The invite is logged as OTHER with
 * the resulting driver status in afterJson (driverApproval.engine
 * .inviteDriver), so the status disambiguates what OTHER actually did.
 */
function adminActionLabel(a: AdminAction): string {
  const status = a.afterJson?.status;
  switch (a.action) {
    case 'DRIVER_APPROVE':
      return 'Driver approved';
    case 'DRIVER_SUSPEND':
      return 'Driver suspended';
    case 'DRIVER_UNSUSPEND':
      return 'Driver unsuspended';
    case 'DRIVER_HOLD':
      return 'Driver put on hold';
    case 'DRIVER_RELEASE':
      return 'Driver hold released';
    case 'DRIVER_MEETING_REQUEST':
      return 'Meeting requested';
    case 'USER_DISABLE':
      return 'User disabled';
    case 'USER_ENABLE':
      return 'User enabled';
    case 'DEALER_APPROVE':
      return 'Dealer approved';
    case 'DEALER_REJECT':
      return 'Dealer rejected';
    case 'OTHER':
      if (status === 'INVITED') return 'Driver invited';
      if (status === 'ON_HOLD') return 'Driver put on hold';
      if (status === 'REJECTED') return 'Driver rejected';
      if (status === 'SUSPENDED') return 'Driver suspended';
      if (status) return `Driver status → ${status}`;
      return 'Record updated';
    default:
      return a.action.replace(/_/g, ' ');
  }
}

/**
 * Internal Notes — admin-only scratchpad on the Driver Profile page.
 * Backed by the standalone DriverInternalNote table (never a Driver
 * column), so no driver-facing endpoint can ever return it.
 *
 * The saved note is SHOWN as a message — the input field only exists while
 * editing (pre-filled with the saved text), and saving returns to the
 * message view on the same spot. With no note saved yet the card shows an
 * empty state and an "Add note" button.
 */
function DriverInternalNotesCard({
  userId,
  initialNotes,
  updatedAt,
}: {
  userId: string;
  initialNotes: string | null;
  updatedAt: string | null;
}) {
  const [savedValue, setSavedValue] = useState<string>(initialNotes ?? '');
  const [draft, setDraft] = useState<string>(initialNotes ?? '');
  const [editing, setEditing] = useState<boolean>(false);
  const saveNotes = useSaveDriverInternalNotes();

  const dirty = draft !== savedValue;
  const hasNote = savedValue.trim().length > 0;

  // Server value wins whenever a refetch brings DIFFERENT notes (lifecycle
  // actions elsewhere on the page refetch the detail payload). Saving does
  // NOT refetch (onSuccessInvalidate: false) — the local state above is
  // what shows right after Save. Never clobbers an edit in progress.
  const lastInitialRef = useRef(initialNotes);
  useEffect(() => {
    if (initialNotes === lastInitialRef.current) return;
    lastInitialRef.current = initialNotes;
    setDraft(initialNotes ?? '');
    setSavedValue(initialNotes ?? '');
    setEditing(false);
  }, [initialNotes]);

  const persist = () => {
    if (!dirty || saveNotes.isPending) return;
    saveNotes.mutate(
      { pathParams: { id: userId }, notes: draft },
      {
        onSuccess: () => {
          setSavedValue(draft);
          setEditing(false); // back to the message view, same spot
        },
        onError: () => toast.error('Could not save internal notes'),
      }
    );
  };

  return (
    <Card className="border-slate-200 dark:border-slate-800 shadow-lg overflow-hidden">
      <CardHeader className="border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-center gap-3">
          <FileText className="w-5 h-5 text-slate-400" />
          <div>
            <CardTitle className="text-xl font-black">Internal Notes</CardTitle>
            <CardDescription className="text-sm mt-1">
              Admin-only — never visible to the driver
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="p-6 sm:p-7 space-y-3">
        {editing ? (
          <>
            <Textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={6}
              autoFocus
              placeholder="Private context for the admin team — call notes, decisions, follow-ups…"
              className="rounded-xl min-h-[140px]"
            />
            <div className="flex items-center justify-end gap-2">
              <Button
                size="sm"
                variant="outline"
                className="rounded-xl"
                disabled={saveNotes.isPending}
                onClick={() => {
                  setDraft(savedValue);
                  setEditing(false);
                }}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                className="rounded-xl"
                disabled={!dirty || saveNotes.isPending}
                onClick={persist}
              >
                <Save className="w-4 h-4 mr-1" />
                {saveNotes.isPending ? 'Saving…' : 'Save'}
              </Button>
            </div>
          </>
        ) : (
          <>
            {hasNote ? (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 p-4">
                <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700 dark:text-slate-300">
                  {savedValue}
                </p>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-4">
                <p className="text-sm text-slate-400">
                  No internal notes yet — click “Add note” to write one.
                </p>
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-400">
                {updatedAt ? `Last updated ${formatDateTime(updatedAt)}` : ''}
              </span>
              <Button
                size="sm"
                variant="outline"
                className="rounded-xl"
                onClick={() => {
                  setDraft(savedValue);
                  setEditing(true);
                }}
              >
                <Edit className="w-4 h-4 mr-1" />
                {hasNote ? 'Edit' : 'Add note'}
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

// ==================== SKELETON LOADERS ====================

function DetailSkeleton() {
  return (
    <div className="space-y-6">
      <div className="flex gap-4">
        <Skeleton className="h-10 w-40 rounded-xl" />
        <Skeleton className="h-10 w-32 rounded-xl" />
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7">
          <Card className="border-slate-200 dark:border-slate-800">
            <CardHeader>
              <Skeleton className="h-6 w-48" />
            </CardHeader>
            <CardContent className="space-y-4">
              {[1, 2, 3, 4, 5, 6].map((i) => (
                <Skeleton key={i} className="h-12 w-full rounded-xl" />
              ))}
            </CardContent>
          </Card>
        </div>
        <div className="lg:col-span-5 space-y-6">
          {[1, 2].map((i) => (
            <Card key={i} className="border-slate-200 dark:border-slate-800">
              <CardHeader>
                <Skeleton className="h-6 w-32" />
              </CardHeader>
              <CardContent>
                <Skeleton className="h-24 w-full rounded-xl" />
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}

// ==================== MAIN COMPONENT ====================

export default function AdminUserDetailPage({ userId }: AdminUserDetailPageProps) {
  const navigate = useNavigate();
  const actorUserId = getActorUserId();

  // ══ Working-set pager (Previous / Next user) ══
  // The users list persists the ordered ids of the page the admin last
  // viewed (sessionStorage, per tab — see admin-users.tsx working-set
  // section). This pager walks exactly that working set, so "I'm done with
  // this user → next user" never requires going back through the list and
  // re-paging to find where you were. Hidden entirely when the current user
  // isn't in the stored set (deep link, direct URL, stale tab) — the buttons
  // don't render instead of guessing an order the admin never chose.
  const workingSetIds = useMemo<string[]>(() => {
    try {
      const raw = sessionStorage.getItem('admin-users-working-set-v1');
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      const ids = (parsed as { ids?: unknown })?.ids;
      return Array.isArray(ids)
        ? ids.filter((id): id is string => typeof id === 'string')
        : [];
    } catch {
      return [];
    }
  }, []);

  const workingSetIndex = workingSetIds.indexOf(userId);
  const prevUserId = workingSetIndex > 0 ? workingSetIds[workingSetIndex - 1] : null;
  const nextUserId =
    workingSetIndex >= 0 && workingSetIndex < workingSetIds.length - 1
      ? workingSetIds[workingSetIndex + 1]
      : null;

  const goToUser = useCallback(
    (id: string) => {
      // Same navigation pattern the users list uses (handleViewUser) — the
      // template-literal path is how this param route is addressed everywhere
      // in the codebase and keeps TanStack's param typing happy.
      navigate({ to: `/admin-user-detail/${id}` });
    },
    [navigate],
  );

  // Keyboard shortcuts: Alt+← / Alt+→ walk the working set. Alt keeps the
  // shortcuts from colliding with typing — plain arrows keep scrolling and
  // text-caret behavior exactly as before. Fields are skipped while a form
  // control is focused so editing is never interrupted.
  useEffect(() => {
    if (!prevUserId && !nextUserId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable ||
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
      ) {
        return;
      }
      if (e.key === 'ArrowLeft' && prevUserId) {
        e.preventDefault();
        goToUser(prevUserId);
      } else if (e.key === 'ArrowRight' && nextUserId) {
        e.preventDefault();
        goToUser(nextUserId);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [prevUserId, nextUserId, goToUser]);

  // Switching users via the pager must start each profile clean: the
  // previous profile's edit session and SSN visibility never leak into the
  // next user, and the view resets to the top of the new profile.
  useEffect(() => {
    setEditMode('none');
    setSsnVisible(false);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [userId]);

  // Dialog state — 'delete-user' is used for orphaned User rows (no
  // Customer/Driver attached) so admin can clean up failed signups in-place.
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogAction, setDialogAction] = useState<'approve-customer' | 'reject-customer' | 'suspend-customer' | 'unsuspend-customer' | 'invite-driver' | 'resend-invite-driver' | 'approve-driver' | 'reject-driver' | 'hold-driver' | 'release-driver-hold' | 'suspend-driver' | 'unsuspend-driver' | 'delete-user'>('approve-customer');

  // Request Meeting dialog — the reusable RequestMeetingDialog (shared
  // with the Users table). The subject is this page's user.
  const [requestMeetingOpen, setRequestMeetingOpen] = useState(false);

  // Edit mode state
  const [editMode, setEditMode] = useState<'none' | 'user' | 'customer' | 'driver'>('none');
  const [postpaidEnabled, setPostpaidEnabled] = useState(false);

  // SSN visibility state — masked by default. The eye toggle also drives the
  // AUDITED decrypt fetch: the detail payload only ever carries the last 4
  // digits; the full SSN is decrypted server-side on demand via
  // GET /api/users/:id/driver-ssn, which writes an AdminAuditLog row for
  // every successful reveal. staleTime 0 + enabled-gated so each explicit
  // reveal is a fresh, individually-audited call — nothing decrypts just
  // because the profile page opened.
  const [ssnVisible, setSsnVisible] = useState(false);
  const ssnRevealQuery = useDataQuery<{
    available: boolean;
    ssn?: string;
    lastFour?: string | null;
    reason?: string;
    message?: string;
  }>({
    apiEndPoint: `${import.meta.env.VITE_API_URL}/api/users/${userId}/driver-ssn`,
    queryKey: ['admin', 'driver-ssn', userId],
    enabled: ssnVisible,
    noFilter: true,
    staleTime: 0,
  });

  // Photo dialog state
  const [photoDialogOpen, setPhotoDialogOpen] = useState(false);
  const [photoDialogSrc, setPhotoDialogSrc] = useState('');
  const [photoDialogTitle, setPhotoDialogTitle] = useState('');
  const [photoDialogCanUpdate, setPhotoDialogCanUpdate] = useState(false);
  const UPLOAD_URL = import.meta.env.VITE_API_URL || '';
  const photoUpload = usePhotoUpload(`${UPLOAD_URL}/api/public/uploads/driver-selfie`);
  const pendingPhotoUrl = photoUpload.pendingUrl;

  // ── Billing switch state ──
  const [billingSwitchOpen, setBillingSwitchOpen] = useState(false);
  const [billingSwitchTarget, setBillingSwitchTarget] = useState<'PREPAID' | 'POSTPAID'>('PREPAID');

  // ── Postpaid highlight state ──
  // When the admin switches a dealer from Prepaid → Postpaid and the
  // dealer has no existing Stripe subscription, we set this to true.
  // The PostpaidBillingCard uses it to render an emphasized border +
  // shadow + a "Setup required" banner so the admin remembers to click
  // the "Setup Postpaid" button. Cleared either when the admin clicks
  // Setup (onSetupComplete) or after 30 seconds (whichever comes first).
  const [highlightPostpaid, setHighlightPostpaid] = useState(false);
  const postpaidCardRef = React.useRef<HTMLDivElement>(null);

  const openPhotoDialog = (src: string, title: string, canUpdate: boolean) => {
    setPhotoDialogSrc(src);
    setPhotoDialogTitle(title);
    setPhotoDialogCanUpdate(canUpdate);
    setPhotoDialogOpen(true);
  };

  // ==================== QUERIES ====================

  const {
    data: user,
    isLoading,
    isError,
    refetch,
  } = useAdminUserDetail(userId);

  // ── Billing switch hooks (MUST be after useAdminUserDetail so
  //    user is defined for the customerId) ──
  const customerId = user?.customer?.id;
  const { data: switchEligibility, isLoading: switchEligibilityLoading, refetch: refetchSwitchCheck } = useDataQuery<SwitchEligibility>({
    apiEndPoint: `${import.meta.env.VITE_API_URL}/api/postpaid-billing/dealers/${customerId}/switch-check`,
    noFilter: true,
    enabled: false,
  });

  // ── Stripe Connect name-mismatch flag (Task 123, FLAG ONLY) ──
  // Surfaces when the name the driver typed on Stripe differs from the
  // legal name in our database. The backend intentionally does NOT
  // auto-correct; the fix happens on the driver side (Driver Wallet →
  // "Update bank account or details" → Stripe hosted portal).
  const driverIdForStripe = user?.driver?.id;
  // AB5: applied pay-minimum change history (driver themself or admin).
  const { data: payoutHistory } = useDataQuery<{
    items: Array<{
      id: string
      minPayoutPerJob: number | null
      minPayoutPerMile: number | null
      maxTripDistanceMiles: number | null
      createdAt: string
    }>
  }>({
    apiEndPoint: `${import.meta.env.VITE_API_URL}/api/drivers/${user?.driver?.id}/payout-preference-history`,
    noFilter: true,
    enabled: !!user?.driver?.id,
  })

  const { data: driverConnectStatus } = useDataQuery<{
    setupComplete: boolean;
    needsOnboarding: boolean;
    nameOnStripe?: string | null;
    profileName?: string | null;
    nameMatchesProfile?: boolean | null;
  }>({
    apiEndPoint: `${import.meta.env.VITE_API_URL}/api/payments/stripe/connect/status/${driverIdForStripe}`,
    noFilter: true,
    enabled: !!driverIdForStripe,
  });

  // Compute the postpaid status endpoint so we can invalidate it when
  // the billing mode switches (otherwise PostpaidBillingCard would
  // keep showing stale data for up to 60s, since it polls on a 60s
  // interval). invalidating the query forces an immediate refetch.
  const postpaidStatusEndpoint = customerId
    ? `${import.meta.env.VITE_API_URL}/api/postpaid-billing/dealers/${customerId}/status`
    : '';

  const switchBillingMutation = useDataMutation<any, any>({
    apiEndPoint: `${import.meta.env.VITE_API_URL}/api/postpaid-billing/dealers/${customerId}/switch-billing`,
    method: 'POST',
    // Invalidate both the admin-user-detail query (so user.customer.postpaidEnabled
    // updates immediately) and the postpaid status query (so
    // PostpaidBillingCard's status refetches immediately rather than
    // waiting for the 60s poll).
    invalidateQueryKey: postpaidStatusEndpoint
      ? [
          ['admin-user-detail', userId],
          ['data', postpaidStatusEndpoint],
        ]
      : [['admin-user-detail', userId]],
  });

  const openBillingSwitch = (target: 'PREPAID' | 'POSTPAID') => {
    setBillingSwitchTarget(target);
    setBillingSwitchOpen(true);
    refetchSwitchCheck();
  };

  const handleConfirmBillingSwitch = () => {
    switchBillingMutation.mutate(
      { mode: billingSwitchTarget },
      {
        onSuccess: (data: any) => {
          // The backend returns { ok, dealerId, mode, stripeCustomerId,
          // stripeSubscriptionId, subscriptionReactivated, setupRequired }.
          // With the AUTO-SETUP pattern, the switch either fully succeeds
          // (Stripe customer + subscription created/reactivated + flags
          // flipped) OR fully fails (no state change, error toast shown).
          // setupRequired=true means a NEW Stripe customer + subscription
          // was created by this switch (vs. reactivating an existing one).
          const switchedToPostpaid = billingSwitchTarget === 'POSTPAID';
          const reactivated = Boolean(data?.subscriptionReactivated);
          const setupRequired = Boolean(data?.setupRequired);
          const newSubId = data?.stripeSubscriptionId;

          if (switchedToPostpaid) {
            if (reactivated) {
              toast.success('Postpaid billing reactivated', {
                description:
                  'Existing Stripe subscription reactivated. The dealer can now ' +
                  'create postpaid deliveries.',
              });
            } else if (setupRequired) {
              toast.success('Switched to Postpaid billing — setup complete', {
                description:
                  `A new Stripe customer + $0/week subscription was created ` +
                  `(subscription ID: ${newSubId ? newSubId.slice(0, 20) + '...' : 'n/a'}). ` +
                  `The dealer can now create postpaid deliveries.`,
              });
            } else {
              toast.success('Switched to Postpaid billing');
            }
          } else {
            toast.success('Switched to Prepaid billing', {
              description:
                'New deliveries will be charged immediately. The Stripe subscription ' +
                'will be cancelled at the end of the current billing period.',
            });
          }

          setBillingSwitchOpen(false);

          // Trigger highlight + scroll for prepaid → postpaid switches.
          // The refetch() below will refresh the user data so
          // user.customer.postpaidEnabled flips to true. The
          // PostpaidBillingCard will then re-render and (because we
          // pass highlight=true) show the emphasized border +
          // confirmation banner. The invalidateQueryKey above also
          // forces the postpaid STATUS query to refetch immediately so
          // the card's internal state (stripe refs, unpaid count, etc.)
          // is current — no 60s wait.
          //
          // Note: with auto-setup, the highlight is now a confirmation
          // that setup succeeded (not a reminder to click Setup). The
          // auto-clear after 30s still applies (see useEffect below).
          if (switchedToPostpaid) {
            setHighlightPostpaid(true);
          } else {
            setHighlightPostpaid(false);
          }

          refetch();

          // Scroll to the Postpaid Billing card after a short delay
          // so the DOM has time to update with the new state and the
          // card's highlight is visible.
          if (switchedToPostpaid) {
            setTimeout(() => {
              postpaidCardRef.current?.scrollIntoView({
                behavior: 'smooth',
                block: 'center',
              });
            }, 350);
          }
        },
        onError: (error: Error) => {
          toast.error('Billing switch failed', {
            description:
              error.message ||
              'The dealer remains on their current billing mode. ' +
              'Fix the underlying issue (e.g. Stripe configuration) and try again.',
          });
        },
      }
    );
  };

  // ==================== MUTATIONS ====================

  const approveCustomerMutation = useApproveCustomer();
  const rejectCustomerMutation = useRejectCustomer();
  const suspendCustomerMutation = useSuspendCustomer();
  const unsuspendCustomerMutation = useUnsuspendCustomer();
  const approveDriverMutation = useApproveDriver();
  const inviteDriverMutation = useInviteDriver();
  const requestMeetingMutation = useRequestDriverMeeting();
  const resendInviteDriverMutation = useResendInviteDriver();
  const rejectDriverMutation = useRejectDriver();
  const holdDriverMutation = useHoldDriver();
  const releaseDriverHoldMutation = useReleaseDriverHold();
  const suspendDriverMutation = useSuspendDriver();
  const unsuspendDriverMutation = useUnsuspendDriver();
  const adminUpdateUserMutation = useAdminUpdateUser();
  const deleteUserMutation = useDeleteUser();

  // ==================== FORMS ====================

  const suspendForm = useForm<SuspendFormData>({
    resolver: zodResolver(suspendSchema),
    defaultValues: { reason: '' },
  });

  const rejectForm = useForm<RejectFormData>({
    resolver: zodResolver(rejectSchema),
    defaultValues: { reason: '' },
  });

  const holdForm = useForm<HoldFormData>({
    resolver: zodResolver(holdSchema),
    defaultValues: { reason: '' },
  });

  const editUserForm = useForm<EditUserFormData>({
    resolver: zodResolver(editUserSchema),
  });

  const editCustomerForm = useForm<EditCustomerFormData>({
    resolver: zodResolver(editCustomerSchema),
  });

  const editDriverForm = useForm<EditDriverFormData>({
    resolver: zodResolver(editDriverSchema),
  });

  // ==================== EFFECTS ====================

  // Initialize edit forms when user data loads
  React.useEffect(() => {
    if (user) {
      // Resolve the best available phone for the User-account edit form.
      // For drivers the canonical phone is user.driver.phone; for
      // business/private customers it usually lives on the customer record
      // (businessPhone for the business line, contactPhone for the account
      // contact). user.phone itself is often null for these roles.
      const bestUserPhone =
        user.phone ||
        user.driver?.phone ||
        user.customer?.businessPhone ||
        user.customer?.contactPhone ||
        user.customer?.phone ||
        '';
      editUserForm.reset({
        email: user.email,
        username: user.username,
        fullName: user.fullName,
        phone: bestUserPhone,
      });
      if (user.customer) {
        editCustomerForm.reset({
          phone: user.customer.phone || '',
          contactName: user.customer.contactName || '',
          contactEmail: user.customer.contactEmail || '',
          contactPhone: user.customer.contactPhone || '',
          defaultPickupId: user.customer.defaultPickup?.id || '',
          postpaidEnabled: user.customer.postpaidEnabled,
        });
        setPostpaidEnabled(user.customer.postpaidEnabled);
      }
      if (user.driver) {
        editDriverForm.reset({
          phone: user.driver.phone || '',
          profilePhotoUrl: user.driver.profilePhotoUrl || '',
          selfiePhotoUrl: user.driver.selfiePhotoUrl || '',
          residentialZip: user.driver.residentialZip || '',
          preferredRadius: user.driver.preferences?.radiusMiles ? String(user.driver.preferences.radiusMiles) : '',
        });
      }
    }
  }, [user]);

  // Auto-clear the postpaid highlight after 30 seconds. The highlight
  // is also cleared when the admin clicks the "Setup Postpaid" button
  // (see onSetupComplete prop) or when switching back to prepaid. This
  // effect is a safety net so the highlight doesn't stay on forever
  // if the admin navigates away from the action without completing setup.
  React.useEffect(() => {
    if (!highlightPostpaid) return;
    const timer = setTimeout(() => {
      setHighlightPostpaid(false);
    }, 30_000);
    return () => clearTimeout(timer);
  }, [highlightPostpaid]);

  // ==================== HANDLERS ====================

  const openDialog = (action: typeof dialogAction) => {
    setDialogAction(action);
    setDialogOpen(true);
    suspendForm.reset();
    rejectForm.reset();
    holdForm.reset();
  };

  const closeDialog = () => {
    setDialogOpen(false);
  };

  const handleApproveCustomer = () => {
    if (!user || !actorUserId) return;
    approveCustomerMutation.mutate(
      {
        pathParams: { id: user.id },
        actorUserId,
      },
      {
        onSuccess: (data: any) => {
          // The backend may return a `postpaidSetupWarning` field if
          // the admin approved the customer as postpaid but the Stripe
          // auto-setup failed. In that case, the customer is approved
          // as PREPAID instead (no half-state), and the warning explains
          // why + how to fix it. Show a warning toast (not success).
          if (data?.postpaidSetupWarning) {
            toast.warning('Customer approved as Prepaid', {
              description: data.postpaidSetupWarning,
            });
          } else {
            toast.success('Customer approved successfully');
          }
          closeDialog();
          refetch();
        },
        onError: () => toast.error('Failed to approve customer'),
      }
    );
  };

  const handleRejectCustomer = (data: RejectFormData) => {
    if (!user || !actorUserId) return;
    rejectCustomerMutation.mutate(
      {
        pathParams: { id: user.id },
        ...data,
        actorUserId,
      },
      {
        onSuccess: () => {
          toast.success('Customer rejected');
          closeDialog();
          refetch();
        },
        onError: () => toast.error('Failed to reject customer'),
      }
    );
  };

  const handleSuspendCustomer = (data: SuspendFormData) => {
    if (!user || !actorUserId) return;
    suspendCustomerMutation.mutate(
      {
        pathParams: { id: user.id },
        ...data,
        actorUserId,
      },
      {
        onSuccess: () => {
          toast.success('Customer suspended successfully');
          closeDialog();
          refetch();
        },
        onError: () => toast.error('Failed to suspend customer'),
      }
    );
  };

  const handleUnsuspendCustomer = () => {
    if (!user || !actorUserId) return;
    unsuspendCustomerMutation.mutate(
      {
        pathParams: { id: user.id },
        actorUserId,
      },
      {
        onSuccess: () => {
          toast.success('Customer unsuspended successfully');
          closeDialog();
          refetch();
        },
        onError: () => toast.error('Failed to unsuspend customer'),
      }
    );
  };

  const handleInviteDriver = useCallback(() => {
    if (!user) return;
    inviteDriverMutation.mutate(
      { pathParams: { id: user.id }, actorUserId: getActorUserId() },
      {
        onSuccess: () => {
          toast.success('Driver invited successfully');
          closeDialog();
          refetch();
        },
        onError: () => toast.error('Failed to invite driver'),
      }
    );
  }, [user, inviteDriverMutation, closeDialog, refetch]);

  const handleResendInviteDriver = useCallback(() => {
    if (!user) return;
    resendInviteDriverMutation.mutate(
      { pathParams: { id: user.id }, actorUserId: getActorUserId() },
      {
        onSuccess: () => {
          toast.success('Invite resent successfully');
          closeDialog();
          refetch();
        },
        onError: (error: any) =>
          toast.error('Failed to resend invite', {
            description: error?.message || 'Please try again.',
          }),
      }
    );
  }, [user, resendInviteDriverMutation, closeDialog, refetch]);

  // Request Meeting — sends the composed email + flips the status in one
  // backend transaction. A failure leaves the driver in Pending Approval
  // and the error surfaces here so the admin can retry.
  const handleRequestMeeting = useCallback(
    (message: string, fromMode: 'platform' | 'mine', fromEmail: string) => {
      if (!user) return;
      requestMeetingMutation.mutate(
        {
          pathParams: { id: user.id },
          message,
          actorUserId: getActorUserId(),
          fromMode,
          fromEmail,
        },
        {
          onSuccess: () => {
            toast.success('Meeting request sent', {
              description: 'The driver was emailed and moved to Meeting Requested.',
            });
            setRequestMeetingOpen(false);
            refetch();
          },
          onError: (error: any) =>
            toast.error('Failed to send meeting request', {
              description: error?.message ||
                'The email could not be sent — the driver stays in Pending Approval. Fix the issue and retry.',
            }),
        }
      );
  }, [user, requestMeetingMutation, refetch]);

  const handleApproveDriver = () => {
    if (!user || !actorUserId) return;
    approveDriverMutation.mutate(
      {
        pathParams: { id: user.id },
        actorUserId,
      },
      {
        onSuccess: () => {
          toast.success('Driver approved successfully');
          closeDialog();
          refetch();
        },
        onError: () => toast.error('Failed to approve driver'),
      }
    );
  };

  const handleRejectDriver = (data: RejectFormData) => {
    if (!user || !actorUserId) return;
    rejectDriverMutation.mutate(
      {
        pathParams: { id: user.id },
        ...data,
        actorUserId,
      },
      {
        onSuccess: () => {
          toast.success('Driver rejected');
          closeDialog();
          refetch();
        },
        onError: () => toast.error('Failed to reject driver'),
      }
    );
  };

  const handleHoldDriver = (data: HoldFormData) => {
    if (!user || !actorUserId) return;
    holdDriverMutation.mutate(
      {
        pathParams: { id: user.id },
        reason: data.reason?.trim() ? data.reason.trim() : undefined,
        actorUserId,
      },
      {
        onSuccess: () => {
          toast.success('Driver put on hold', {
            description: 'No notification was sent to the applicant. Release the hold or reject the application at any time.',
          });
          closeDialog();
          refetch();
        },
        onError: (error: any) =>
          toast.error('Failed to put driver on hold', {
            description: error?.message || 'Please try again.',
          }),
      }
    );
  };

  const handleReleaseDriverHold = () => {
    if (!user || !actorUserId) return;
    releaseDriverHoldMutation.mutate(
      { pathParams: { id: user.id }, actorUserId },
      {
        onSuccess: () => {
          toast.success('Hold released', {
            description: 'The driver was restored to the funnel stage they were in when held.',
          });
          closeDialog();
          refetch();
        },
        onError: (error: any) =>
          toast.error('Failed to release hold', {
            description: error?.message || 'Please try again.',
          }),
      }
    );
  };

  const handleSuspendDriver = (data: SuspendFormData) => {
    if (!user || !actorUserId) return;
    suspendDriverMutation.mutate(
      {
        pathParams: { id: user.id },
        ...data,
        actorUserId,
      },
      {
        onSuccess: () => {
          toast.success('Driver suspended successfully');
          closeDialog();
          refetch();
        },
        onError: () => toast.error('Failed to suspend driver'),
      }
    );
  };

  const handleUnsuspendDriver = () => {
    if (!user || !actorUserId) return;
    unsuspendDriverMutation.mutate(
      {
        pathParams: { id: user.id },
        actorUserId,
      },
      {
        onSuccess: () => {
          toast.success('Driver unsuspended successfully');
          closeDialog();
          refetch();
        },
        onError: () => toast.error('Failed to unsuspend driver'),
      }
    );
  };

  // ==================== EDIT HANDLERS ====================

  const startEditMode = (mode: 'user' | 'customer' | 'driver') => {
    setEditMode(mode);
  };

  const cancelEditMode = () => {
    setEditMode('none');
    // Reset forms to original values
    if (user) {
      editUserForm.reset({
        email: user.email,
        username: user.username,
        fullName: user.fullName,
        phone: user.phone || '',
      });
      if (user.customer) {
        editCustomerForm.reset({
          phone: user.customer.phone || '',
          contactName: user.customer.contactName || '',
          contactEmail: user.customer.contactEmail || '',
          contactPhone: user.customer.contactPhone || '',
          defaultPickupId: user.customer.defaultPickup?.id || '',
          postpaidEnabled: user.customer.postpaidEnabled,
        });
        setPostpaidEnabled(user.customer.postpaidEnabled);
      }
      if (user.driver) {
        editDriverForm.reset({
          phone: user.driver.phone || '',
          profilePhotoUrl: user.driver.profilePhotoUrl || '',
          selfiePhotoUrl: user.driver.selfiePhotoUrl || '',
          residentialZip: user.driver.residentialZip || '',
          preferredRadius: user.driver.preferences?.radiusMiles ? String(user.driver.preferences.radiusMiles) : '',
        });
      }
      photoUpload.clearPending();
    }
  };

  const handleEditUser = (data: EditUserFormData) => {
    if (!user) return;
    const updateData: AdminUpdateUserRequest = {
      email: data.email,
      username: data.username,
      fullName: data.fullName,
      phone: data.phone || undefined,
    };
    adminUpdateUserMutation.mutate(
      {
        pathParams: { id: user.id },
        ...updateData,
      },
      {
        onSuccess: () => {
          toast.success('User updated successfully');
          setEditMode('none');
          refetch();
        },
        onError: () => toast.error('Failed to update user'),
      }
    );
  };

  const handleEditCustomer = (data: EditCustomerFormData) => {
    if (!user) return;
    // postpaidEnabled is NOT sent here — billing mode is managed
    // via the Billing Mode card (safe switch with pre-checks + dialog).
    const updateData: AdminUpdateUserRequest = {
      customer: {
        phone: data.phone || undefined,
        contactName: data.contactName || undefined,
        contactEmail: data.contactEmail || undefined,
        contactPhone: data.contactPhone || undefined,
        defaultPickupId: data.defaultPickupId || undefined,
      },
    };
    adminUpdateUserMutation.mutate(
      {
        pathParams: { id: user.id },
        ...updateData,
      },
      {
        onSuccess: () => {
          toast.success('Customer profile updated successfully');
          setEditMode('none');
          refetch();
        },
        onError: () => toast.error('Failed to update customer profile'),
      }
    );
  };

  const handleEditDriver = (data: EditDriverFormData) => {
    if (!user) return;
    const updateData: AdminUpdateUserRequest = {
      driver: {
        phone: data.phone || undefined,
        ...(pendingPhotoUrl ? {
          profilePhotoUrl: pendingPhotoUrl,
          selfiePhotoUrl: pendingPhotoUrl,
        } : {}),
        residentialZip: data.residentialZip || undefined,
      },
    };
    adminUpdateUserMutation.mutate(
      {
        pathParams: { id: user.id },
        ...updateData,
      },
      {
        onSuccess: () => {
          toast.success('Driver profile updated successfully');
          setEditMode('none');
          photoUpload.clearPending();
          refetch();
        },
        onError: () => toast.error('Failed to update driver profile'),
      }
    );
  };

  // Delete an orphaned User row (no Customer/Driver attached). Used by the
  // "Signup Incomplete" card's Delete button. The backend's
  // UserPolicyService.beforeDelete blocks deletion if any related records
  // exist, so this is safe — it will only succeed for genuine orphans.
  // On success, navigate back to the admin users list (this detail page is
  // no longer valid once the row is gone).
  const handleDeleteUser = () => {
    if (!user) return;
    deleteUserMutation.mutate(
      { pathParams: { id: user.id } },
      {
        onSuccess: () => {
          toast.success('User deleted', {
            description: 'The orphaned signup row has been removed. The dealer can now retry with the same email.',
          });
          closeDialog();
          navigate({ to: '/admin-users' });
        },
        onError: (error: any) => {
          toast.error('Failed to delete user', {
            description: error?.message || 'The user may have related records that block deletion. Remove those first.',
          });
        },
      }
    );
  };

  // ==================== RENDER ====================

  const roleColor = user ? getUserRoleColor(user.roles) : 'slate';
  const RoleIcon = user?.roles === 'DRIVER' ? Truck : user?.roles === 'BUSINESS_CUSTOMER' ? Store : user?.roles === 'ADMIN' ? Shield : User;

  return (
    <div className="min-h-screen bg-background-light dark:bg-background-dark font-sans antialiased text-slate-900 dark:text-white">
      {/* Shared admin navbar — same component as every other admin page.
          Replaces the page-local header that silently drifted: it had no
          Support unread badge, no NotificationBell, no measured collapse,
          and a stale mobile menu. Now badge + bell + responsive drawer are
          inherited automatically and can never drift again. */}

      <main className="w-full max-w-[1440px] mx-auto px-6 lg:px-8 py-10 lg:py-12">
        {/* Breadcrumb + working-set pager */}
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Link
            to="/admin-users"
            className="inline-flex items-center gap-2 font-extrabold text-slate-700 dark:text-slate-200 hover:text-primary transition-colors"
          >
            <ArrowLeft className="w-4 h-4 text-primary" />
            Back to Users
          </Link>
          <span className="text-slate-400">/</span>
          <span className="font-black text-slate-900 dark:text-white">User details</span>
          {workingSetIndex >= 0 && workingSetIds.length > 0 && (
            <div className="ml-auto inline-flex items-center gap-1.5">
              <span className="text-xs font-bold text-slate-400 whitespace-nowrap mr-1">
                User {workingSetIndex + 1} of {workingSetIds.length}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!prevUserId}
                onClick={() => prevUserId && goToUser(prevUserId)}
                className="rounded-lg h-8 px-2.5"
                title="Previous user in your list (Alt+←)"
              >
                <ChevronLeft className="w-4 h-4" />
                <span className="hidden sm:inline ml-1 text-xs">Prev</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!nextUserId}
                onClick={() => nextUserId && goToUser(nextUserId)}
                className="rounded-lg h-8 px-2.5"
                title="Next user in your list (Alt+→)"
              >
                <span className="hidden sm:inline mr-1 text-xs">Next</span>
                <ChevronRight className="w-4 h-4" />
              </Button>
            </div>
          )}
        </div>

        {/* Loading State */}
        {isLoading && <DetailSkeleton />}

        {/* Error State */}
        {isError && (
          <div className="mt-8 text-center py-12">
            <AlertCircle className="w-12 h-12 text-rose-500 mx-auto mb-4" />
            <h2 className="text-xl font-bold text-slate-900 dark:text-white mb-2">Failed to load user</h2>
            <p className="text-slate-600 dark:text-slate-400 mb-4">
              Unable to fetch user details. Please try again.
            </p>
            <Button onClick={() => refetch()} variant="outline" className="rounded-xl">
              <RefreshCw className="w-4 h-4 mr-2" />
              Try Again
            </Button>
          </div>
        )}

        {/* User Detail Content */}
        {user && (
          <>
            {/* Title */}
            <section className="mt-6 flex flex-col xl:flex-row xl:items-start xl:justify-between gap-6">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <PillBadge icon={User} color="slate">
                    User Profile
                  </PillBadge>

                  <PillBadge icon={RoleIcon} color={roleColor === 'primary' ? 'indigo' : roleColor as any}>
                    {USER_ROLE_LABELS[user.roles]}
                  </PillBadge>

                  {user.roles === 'ADMIN' ? (
                    // Admin lifecycle badge — same statuses and login rules
                    // as the Users list: only verified, enabled admins read
                    // Active; pending/expired/disabled cannot sign in.
                    <AdminLifecycleBadge status={effectiveAdminStatus(user)} />
                  ) : (
                    <StatusBadge
                      status={user.isActive ? 'Active' : 'Inactive'}
                      color={user.isActive ? 'emerald' : 'slate'}
                      icon={user.isActive ? CheckCircle : Ban}
                    />
                  )}

                  {/* "Suspended" is customer/driver vocabulary — admins get
                      the lifecycle badge above (Disabled), no duplicate. */}
                  {user.disabledAt && user.roles !== 'ADMIN' && (
                    <StatusBadge status="Suspended" color="rose" icon={Ban} />
                  )}

                  {/* Driver pipeline hold — amber "ON HOLD" pill (same
                      style family as the Suspended pill above). The full
                      driver-lifecycle badge also shows in the Driver card. */}
                  {user.driver?.status === 'ON_HOLD' && (
                    <StatusBadge status="On Hold" color="amber" icon={PauseCircle} />
                  )}
                </div>

                <h1 className="text-3xl lg:text-4xl font-black text-slate-900 dark:text-white mt-4">
                  {user.fullName}
                </h1>
                <p className="text-slate-600 dark:text-slate-400 mt-2 text-lg max-w-3xl leading-relaxed">
                  View identity, role, related records, and activity. Take actions like suspend access.
                </p>
              </div>

              <div className="flex flex-col sm:flex-row gap-3 flex-wrap">
                <Button
                  onClick={() => refetch()}
                  variant="outline"
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl border border-slate-200 dark:border-slate-800 hover:bg-primary/5 transition"
                >
                  <RefreshCw className="w-4 h-4 text-primary" />
                  Refresh
                </Button>
                
                {/* Customer suspended - show Unsuspend Customer */}
                {!user.disabledAt && user.customer?.approvalStatus === 'SUSPENDED' && (
                  <Button
                    onClick={() => openDialog('unsuspend-customer')}
                    className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-emerald-600 text-white hover:opacity-90 transition"
                  >
                    <CheckCircle className="w-4 h-4" />
                    Unsuspend Customer
                  </Button>
                )}
                
                {/* Driver suspended - show Unsuspend Driver */}
                {!user.disabledAt && user.driver?.status === 'SUSPENDED' && (
                  <Button
                    onClick={() => openDialog('unsuspend-driver')}
                    className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-emerald-600 text-white hover:opacity-90 transition"
                  >
                    <CheckCircle className="w-4 h-4" />
                    Unsuspend Driver
                  </Button>
                )}
                
                {/* Driver invited - show Resend Invite + Hold */}
                {!user.disabledAt && user.driver?.status === 'INVITED' && (
                  <>
                    <Button onClick={() => openDialog('resend-invite-driver')} className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-sky-600 text-white hover:opacity-90 transition">
                      <Send className="w-4 h-4" />
                      Resend Invite
                    </Button>
                    <Button
                      onClick={() => openDialog('hold-driver')}
                      className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-amber-500 text-white hover:opacity-90 transition"
                    >
                      <PauseCircle className="w-4 h-4" />
                      Hold
                    </Button>
                  </>
                )}
                {/* Driver waitlisted - show Invite / Hold / Reject.
                    Hold sits between Invite and Reject (owner request):
                    neutral amber, distinct from blue Invite and red Reject. */}
                {!user.disabledAt && user.driver?.status === 'WAITLISTED' && (
                  <>
                    <Button onClick={() => openDialog('invite-driver')} className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-sky-600 text-white hover:opacity-90 transition">
                      <Send className="w-4 h-4" />
                      Invite Driver
                    </Button>
                    <Button
                      onClick={() => openDialog('hold-driver')}
                      className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-amber-500 text-white hover:opacity-90 transition"
                    >
                      <PauseCircle className="w-4 h-4" />
                      Hold
                    </Button>
                    <Button
                      onClick={() => openDialog('reject-driver')}
                      variant="destructive"
                      className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl"
                    >
                      <XCircle className="w-4 h-4" />
                      Reject Driver
                    </Button>
                  </>
                )}
                {/* Driver pending approval - Approve / Request Meeting /
                    Hold / Reject. Request Meeting opens the reusable email
                    dialog and moves the driver to MEETING_REQUESTED in the
                    same backend transaction that sends the email. */}
                {!user.disabledAt && user.driver?.status === 'PENDING_APPROVAL' && (
                  <>
                    <Button
                      onClick={() => openDialog('approve-driver')}
                      className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-emerald-600 text-white hover:opacity-90 transition"
                    >
                      <CheckCircle className="w-4 h-4" />
                      Approve Driver
                    </Button>
                    <Button
                      onClick={() => setRequestMeetingOpen(true)}
                      className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-violet-600 text-white hover:opacity-90 transition"
                    >
                      <CalendarClock className="w-4 h-4" />
                      Request Meeting
                    </Button>
                    <Button
                      onClick={() => openDialog('hold-driver')}
                      className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-amber-500 text-white hover:opacity-90 transition"
                    >
                      <PauseCircle className="w-4 h-4" />
                      Hold
                    </Button>
                    <Button
                      onClick={() => openDialog('reject-driver')}
                      variant="destructive"
                      className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl"
                    >
                      <XCircle className="w-4 h-4" />
                      Reject Driver
                    </Button>
                  </>
                )}
                {/* Driver meeting requested - Approve / Reject. The
                    scheduling email already went out; Approve closes the
                    loop after the meeting, Reject is the exit for
                    no-shows / failed meetings. */}
                {!user.disabledAt && user.driver?.status === 'MEETING_REQUESTED' && (
                  <>
                    <Button
                      onClick={() => openDialog('approve-driver')}
                      className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-emerald-600 text-white hover:opacity-90 transition"
                    >
                      <CheckCircle className="w-4 h-4" />
                      Approve Driver
                    </Button>
                    {/* Resend — same dialog + same backend endpoint as the
                        first request; the mail goes out again and the
                        status stays MEETING_REQUESTED. */}
                    <Button
                      onClick={() => setRequestMeetingOpen(true)}
                      className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-violet-600 text-white hover:opacity-90 transition"
                    >
                      <CalendarClock className="w-4 h-4" />
                      Resend Meeting Request
                    </Button>
                    <Button
                      onClick={() => openDialog('reject-driver')}
                      variant="destructive"
                      className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl"
                    >
                      <XCircle className="w-4 h-4" />
                      Reject Driver
                    </Button>
                  </>
                )}
                {/* Driver on hold - show Release Hold / Reject.
                    Release restores the pre-hold funnel stage (heldFromStatus
                    — WAITLISTED / INVITED / PENDING_APPROVAL); Reject is the
                    permanent exit. Both are audited. */}
                {!user.disabledAt && user.driver?.status === 'ON_HOLD' && (
                  <>
                    <Button
                      onClick={() => openDialog('release-driver-hold')}
                      className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-emerald-600 text-white hover:opacity-90 transition"
                    >
                      <CheckCircle className="w-4 h-4" />
                      Release Hold
                    </Button>
                    <Button
                      onClick={() => openDialog('reject-driver')}
                      variant="destructive"
                      className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl"
                    >
                      <XCircle className="w-4 h-4" />
                      Reject Driver
                    </Button>
                  </>
                )}
                {/* Driver rejected - show Approve button */}
                {!user.disabledAt && user.driver?.status === 'REJECTED' && (
                  <Button onClick={() => openDialog('approve-driver')} className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-emerald-600 text-white hover:opacity-90 transition">
                    <CheckCircle className="w-4 h-4" />
                    Approve Driver
                  </Button>
                )}
                {/* Driver legacy pending */}
                {!user.disabledAt && user.driver?.status === 'PENDING' && (
                  <Badge variant="outline" className="inline-flex items-center gap-2 px-4 py-2 rounded-2xl border-amber-200 text-amber-600 text-sm">Legacy Pending</Badge>
                )}
                
                {/* Customer pending approval - show Approve/Reject */}
                {!user.disabledAt && user.customer?.approvalStatus === 'PENDING' && (
                  <>
                    <Button
                      onClick={() => openDialog('approve-customer')}
                      className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-emerald-600 text-white hover:opacity-90 transition"
                    >
                      <CheckCircle className="w-4 h-4" />
                      Approve Customer
                    </Button>
                    <Button
                      onClick={() => openDialog('reject-customer')}
                      variant="destructive"
                      className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl"
                    >
                      <XCircle className="w-4 h-4" />
                      Reject Customer
                    </Button>
                  </>
                )}
                
                {/* Customer approved - show Suspend Customer */}
                {!user.disabledAt && user.customer?.approvalStatus === 'APPROVED' && (
                  <Button
                    onClick={() => openDialog('suspend-customer')}
                    variant="outline"
                    className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl border-rose-200 text-rose-600 hover:bg-rose-50 transition"
                  >
                    <Ban className="w-4 h-4" />
                    Suspend Customer
                  </Button>
                )}
                
                {/* Driver approved - show Suspend Driver */}
                {!user.disabledAt && user.driver?.status === 'APPROVED' && (
                  <Button
                    onClick={() => openDialog('suspend-driver')}
                    variant="outline"
                    className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl border-rose-200 text-rose-600 hover:bg-rose-50 transition"
                  >
                    <Ban className="w-4 h-4" />
                    Suspend Driver
                  </Button>
                )}
              </div>
            </section>

            {/* Summary */}
            <section className="mt-8 grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Left column - Account summary + admin-only Internal Notes.
                  The Notes card fills the previously empty space under the
                  summary card, level with the Driver Profile card's fields. */}
              <div className="lg:col-span-7 space-y-6">
              <Card className="border-slate-200 dark:border-slate-800 shadow-lg overflow-hidden">
                <CardHeader className="border-b border-slate-100 dark:border-slate-800">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-4">
                      <Avatar className="w-14 h-14 rounded-2xl">
                        <AvatarImage src={user.driver?.profilePhotoUrl || undefined} alt={user.fullName} />
                        <AvatarFallback className="bg-slate-900 text-white dark:bg-white dark:text-slate-950 text-lg font-black">
                          {getInitials(user.fullName)}
                        </AvatarFallback>
                      </Avatar>
                      <div>
                        <CardTitle className="text-xl font-black">Account summary</CardTitle>
                        <CardDescription className="text-sm mt-1">
                          Core identity + access
                        </CardDescription>
                      </div>
                    </div>
                    {editMode === 'none' && (
                      <Button
                        onClick={() => startEditMode('user')}
                        variant="outline"
                        size="sm"
                        className="rounded-xl"
                      >
                        <Edit className="w-4 h-4 mr-1" />
                        Edit
                      </Button>
                    )}
                  </div>
                </CardHeader>

                <CardContent className="p-6 sm:p-7">
                  {editMode === 'user' ? (
                    <form onSubmit={editUserForm.handleSubmit(handleEditUser)} className="space-y-4">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                        <div>
                          <Label className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2 block">
                            Full name
                          </Label>
                          <Input
                            {...editUserForm.register('fullName')}
                            className="rounded-xl"
                            placeholder="Full name"
                          />
                          {editUserForm.formState.errors.fullName && (
                            <p className="text-xs text-rose-500 mt-1">{editUserForm.formState.errors.fullName.message}</p>
                          )}
                        </div>

                        <div>
                          <Label className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2 block">
                            Email
                          </Label>
                          <Input
                            {...editUserForm.register('email')}
                            type="email"
                            className="rounded-xl"
                            placeholder="Email"
                          />
                          {editUserForm.formState.errors.email && (
                            <p className="text-xs text-rose-500 mt-1">{editUserForm.formState.errors.email.message}</p>
                          )}
                        </div>

                        <div>
                          <Label className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2 block">
                            Username
                          </Label>
                          <Input
                            {...editUserForm.register('username')}
                            className="rounded-xl"
                            placeholder="Username"
                          />
                          {editUserForm.formState.errors.username && (
                            <p className="text-xs text-rose-500 mt-1">{editUserForm.formState.errors.username.message}</p>
                          )}
                        </div>

                        <div>
                          <Label className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2 block">
                            Phone
                          </Label>
                          <Input
                            {...editUserForm.register('phone')}
                            className="rounded-xl"
                            placeholder="Phone"
                          />
                        </div>
                      </div>

                      <div className="flex justify-end gap-2 pt-4">
                        <Button
                          type="button"
                          variant="outline"
                          onClick={cancelEditMode}
                          className="rounded-xl"
                        >
                          <XIcon className="w-4 h-4 mr-1" />
                          Cancel
                        </Button>
                        <Button
                          type="submit"
                          className="rounded-xl"
                          disabled={adminUpdateUserMutation.isPending}
                        >
                          <Save className="w-4 h-4 mr-1" />
                          {adminUpdateUserMutation.isPending ? 'Saving...' : 'Save Changes'}
                        </Button>
                      </div>
                    </form>
                  ) : (
                    <>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                        <div>
                          <Label className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2 block">
                            Full name
                          </Label>
                          <div className="text-sm font-medium">{user.fullName}</div>
                        </div>

                        <div>
                          <Label className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2 block">
                            Email
                          </Label>
                          <div className="text-sm font-medium flex items-center gap-2">
                            <Mail className="w-4 h-4 text-slate-400" />
                            {user.email}
                            {user.emailVerifiedAt && (
                              <Badge variant="outline" className="text-[9px] bg-emerald-50 text-emerald-700 border-emerald-200">
                                Verified
                              </Badge>
                            )}
                          </div>
                        </div>

                        <div>
                          <Label className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2 block">
                            Username
                          </Label>
                          <div className="text-sm font-medium">@{user.username}</div>
                        </div>

                        <div>
                          <Label className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2 block">
                            Phone
                          </Label>
                          <div className="text-sm font-medium flex items-center gap-2">
                            <Phone className="w-4 h-4 text-slate-400" />
                            {(() => {
                              // Resolve the best available phone number for this user.
                              // Drivers expose phone on user.driver; business/private
                              // customers usually store it on the customer object
                              // (businessPhone for businesses, contactPhone for the
                              // account contact, customer.phone as a generic fallback).
                              const displayPhone =
                                user.phone ||
                                user.driver?.phone ||
                                user.customer?.businessPhone ||
                                user.customer?.contactPhone ||
                                user.customer?.phone ||
                                '';
                              if (!displayPhone) return '—';
                              return (
                                <a
                                  href={`tel:${displayPhone.replace(/[^+\d]/g, '')}`}
                                  className="text-primary hover:underline"
                                >
                                  {displayPhone}
                                </a>
                              );
                            })()}
                          </div>
                        </div>

                        <div>
                          <Label className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2 block">
                            Role
                          </Label>
                          <div className="text-sm font-medium">
                            <PillBadge icon={RoleIcon} color={roleColor === 'primary' ? 'indigo' : roleColor as any}>
                              {USER_ROLE_LABELS[user.roles]}
                            </PillBadge>
                          </div>
                        </div>

                        <div>
                          <Label className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2 block">
                            Created
                          </Label>
                          <div className="text-sm font-medium flex items-center gap-2">
                            <Calendar className="w-4 h-4 text-slate-400" />
                            {formatDateTime(user.createdAt)}
                          </div>
                        </div>

                        {user.lastLoginAt && (
                          <div>
                            <Label className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2 block">
                              Last Login
                            </Label>
                            <div className="text-sm font-medium flex items-center gap-2">
                              <Clock className="w-4 h-4 text-slate-400" />
                              {formatDateTime(user.lastLoginAt)}
                            </div>
                          </div>
                        )}

                        {user.disabledAt && (
                          <div className="md:col-span-2">
                            <Label className="text-xs font-bold text-rose-600 mb-2 block">
                              Suspended
                            </Label>
                            <div className="text-sm text-rose-700 dark:text-rose-300">
                              <div className="flex items-center gap-2 mb-1">
                                <Ban className="w-4 h-4" />
                                {formatDateTime(user.disabledAt)}
                              </div>
                              {user.disabledReason && (
                                <div className="text-xs bg-rose-50 dark:bg-rose-900/20 p-2 rounded-lg mt-2">
                                  Reason: {user.disabledReason}
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                      </div>

                      <Separator className="my-6" />

                      {/* KPIs */}
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                        <KpiCard
                          label="Deliveries"
                          value={user._count.deliveriesCreated}
                          icon={Package}
                        />
                        <KpiCard
                          label="Notifications"
                          value={user._count.notifEvents}
                          icon={Bell}
                        />
                        <KpiCard
                          label="Admin Actions"
                          value={user._count.adminActions}
                          icon={Shield}
                        />
                        <KpiCard
                          label="Schedule Requests"
                          value={user._count.scheduleChangesRequested}
                          icon={Clock}
                        />
                      </div>
                    </>
                  )}
                </CardContent>
              </Card>

              {/* Admin-only Internal Notes — the saved note shows as a
                  message; Edit swaps in a pre-filled field on the same
                  spot, Save returns the message. Stored server-side in
                  DriverInternalNote (never on Driver), so the driver can
                  never see it. */}
              {user.driver && (
                <DriverInternalNotesCard
                  userId={user.id}
                  initialNotes={user.driver.internalNotes ?? null}
                  updatedAt={user.driver.internalNotesUpdatedAt ?? null}
                />
              )}
              </div>

              {/* Right column */}
              <div className="lg:col-span-5 space-y-6">
                {/* Customer Info */}
                {user.customer && (
                  <Card className="border-slate-200 dark:border-slate-800 shadow-lg overflow-hidden">
                    <CardHeader className="border-b border-slate-100 dark:border-slate-800">
                      <div className="flex items-start justify-between gap-4">
                        <div className="flex items-center gap-3">
                          <Store className="w-5 h-5 text-primary" />
                          <div>
                            <CardTitle className="text-xl font-black">Customer Profile</CardTitle>
                            <CardDescription className="text-sm mt-1">
                              {CUSTOMER_TYPE_LABELS[user.customer.customerType]} customer
                            </CardDescription>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {editMode === 'none' && (
                            <Button
                              onClick={() => startEditMode('customer')}
                              variant="outline"
                              size="sm"
                              className="rounded-xl"
                            >
                              <Edit className="w-4 h-4 mr-1" />
                              Edit
                            </Button>
                          )}
                          <StatusBadge
                            status={CUSTOMER_APPROVAL_STATUS_LABELS[user.customer.approvalStatus]}
                            color={getCustomerApprovalStatusColor(user.customer.approvalStatus)}
                            icon={user.customer.approvalStatus === 'APPROVED' ? CheckCircle : user.customer.approvalStatus === 'SUSPENDED' ? Ban : Clock}
                          />
                        </div>
                      </div>
                    </CardHeader>

                    <CardContent className="p-6 sm:p-7 space-y-4">
                      {editMode === 'customer' ? (
                        <form onSubmit={editCustomerForm.handleSubmit(handleEditCustomer)} className="space-y-4">
                          <div className="space-y-4">
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Contact Name</Label>
                              <Input
                                {...editCustomerForm.register('contactName')}
                                className="rounded-xl mt-1"
                                placeholder="Contact name"
                              />
                            </div>
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Contact Email</Label>
                              <Input
                                {...editCustomerForm.register('contactEmail')}
                                type="email"
                                className="rounded-xl mt-1"
                                placeholder="Contact email"
                              />
                              {editCustomerForm.formState.errors.contactEmail && (
                                <p className="text-xs text-rose-500 mt-1">{editCustomerForm.formState.errors.contactEmail.message}</p>
                              )}
                            </div>
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Contact Phone</Label>
                              <Input
                                {...editCustomerForm.register('contactPhone')}
                                className="rounded-xl mt-1"
                                placeholder="Contact phone"
                              />
                            </div>
                            {/* Payment Type — read-only. Switching is done
                                via the Billing Mode card above the Pricing
                                & Billing section. */}
                            <div className="space-y-2">
                              <Label className="text-xs font-bold text-slate-500">Payment Type</Label>
                              <div className="text-sm">
                                {postpaidEnabled ? (
                                  <Badge className="bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300">Postpaid</Badge>
                                ) : (
                                  <Badge className="bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300">Prepaid</Badge>
                                )}
                              </div>
                              <p className="text-[10px] text-slate-400">
                                To change billing mode, use the Billing Mode card above the Pricing &amp; Billing section.
                              </p>
                            </div>
                          </div>
                          <div className="flex justify-end gap-2 pt-4">
                            <Button
                              type="button"
                              variant="outline"
                              onClick={cancelEditMode}
                              className="rounded-xl"
                            >
                              <XIcon className="w-4 h-4 mr-1" />
                              Cancel
                            </Button>
                            <Button
                              type="submit"
                              className="rounded-xl"
                              disabled={adminUpdateUserMutation.isPending}
                            >
                              <Save className="w-4 h-4 mr-1" />
                              {adminUpdateUserMutation.isPending ? 'Saving...' : 'Save Changes'}
                            </Button>
                          </div>
                        </form>
                      ) : (
                        <>
                          {user.customer.businessName && (
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Business Name</Label>
                              <div className="font-medium">{user.customer.businessName}</div>
                            </div>
                          )}
                          {user.customer.businessAddress && (
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Address</Label>
                              <div className="text-sm flex items-center gap-2">
                                <MapPin className="w-4 h-4 text-slate-400" />
                                {user.customer.businessAddress}
                              </div>
                            </div>
                          )}
                          {user.customer.pickupNotes && (
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Unit / Suite / Pickup Notes</Label>
                              <div className="text-sm">{user.customer.pickupNotes}</div>
                            </div>
                          )}
                          {user.customer.contactName && (
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Contact Name</Label>
                              <div className="text-sm">{user.customer.contactName}</div>
                            </div>
                          )}
                          {user.customer.contactEmail && (
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Contact Email</Label>
                              <div className="text-sm">{user.customer.contactEmail}</div>
                            </div>
                          )}
                          {user.customer.contactPhone && (
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Contact Phone</Label>
                              <div className="text-sm">
                                <a
                                  href={`tel:${user.customer.contactPhone.replace(/[^+\d]/g, '')}`}
                                  className="text-primary hover:underline"
                                >
                                  {user.customer.contactPhone}
                                </a>
                              </div>
                            </div>
                          )}
                          <div className="flex items-center gap-4">
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Payment Type</Label>
                              <div className="text-sm">
                                {user.customer.postpaidEnabled ? (
                                  <Badge className="bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300">Postpaid</Badge>
                                ) : (
                                  <Badge className="bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300">Prepaid</Badge>
                                )}
                              </div>
                            </div>
                            {user.customer.approvedAt && (
                              <div>
                                <Label className="text-xs font-bold text-slate-500">Approved</Label>
                                <div className="text-sm">{formatDate(user.customer.approvedAt)}</div>
                              </div>
                            )}
                          </div>
                          <Separator />
                          <div className="grid grid-cols-2 gap-4">
                            <KpiCard label="Deliveries" value={user.customer._count.deliveries} />
                            <KpiCard label="Quotes" value={user.customer._count.quotes} />
                          </div>
                        </>
                      )}
                    </CardContent>
                  </Card>
                )}

                {/* ── Billing Mode card ──
                    The ONE place where billing mode is switched.
                    Shows the current mode + a Switch button that opens
                    the BillingSwitchDialog (reusable component). */}
                {user.customer?.customerType === 'BUSINESS' && (
                  <Card className="rounded-2xl border-slate-200 dark:border-slate-800">
                    <CardContent className="p-4 flex items-center justify-between gap-4">
                      <div className="flex items-center gap-3">
                        <ArrowLeftRight className="w-5 h-5 text-slate-400" />
                        <div>
                          <p className="text-sm font-bold text-slate-900 dark:text-white">
                            Billing Mode
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                            Current: {user.customer.postpaidEnabled ? (
                              <Badge className="bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300 text-[10px]">Postpaid</Badge>
                            ) : (
                              <Badge className="bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300 text-[10px]">Prepaid</Badge>
                            )}
                          </p>
                        </div>
                      </div>
                      {user.customer.postpaidEnabled ? (
                        <Button
                          onClick={() => openBillingSwitch('PREPAID')}
                          variant="outline"
                          size="sm"
                          className="rounded-xl border-amber-300 text-amber-700 hover:bg-amber-50 dark:border-amber-700 dark:text-amber-300"
                        >
                          <ArrowLeftRight className="w-4 h-4" />
                          <span className="ml-1 font-bold">Switch to Prepaid</span>
                        </Button>
                      ) : (
                        <Button
                          onClick={() => openBillingSwitch('POSTPAID')}
                          variant="outline"
                          size="sm"
                          className="rounded-xl border-blue-300 text-blue-700 hover:bg-blue-50 dark:border-blue-700 dark:text-blue-300"
                        >
                          <ArrowLeftRight className="w-4 h-4" />
                          <span className="ml-1 font-bold">Switch to Postpaid</span>
                        </Button>
                      )}
                    </CardContent>
                  </Card>
                )}

                {/* Pricing & Billing card (items 6-9) */}
                {user.customer && (
                  <CustomerPricingCard
                    customer={user.customer}
                    onPricingChanged={refetch}
                  />
                )}

                {/* Postpaid Billing management card.
                    Always shown for BUSINESS customers (whether
                    postpaidEnabled=true or false). When on prepaid,
                    the card is greyed out + disabled with an inactive
                    notice — but the Stripe refs (customer ID, subscription
                    ID) are still visible.

                    Wrapped in a div with a ref so the page can scroll to
                    this section after a successful prepaid → postpaid
                    switch. The `highlight` prop is set to true after such
                    a switch — the card then shows an emphasized border +
                    shadow + a setup banner so the admin remembers to
                    click the "Setup Postpaid" button (or, if an existing
                    subscription was reactivated, a confirmation banner). */}
                {user.customer?.customerType === 'BUSINESS' && user.customer.id && (
                  <div ref={postpaidCardRef} className="scroll-mt-24">
                    <PostpaidBillingCard
                      dealerId={user.customer.id}
                      highlight={highlightPostpaid}
                      onSetupComplete={() => setHighlightPostpaid(false)}
                    />
                  </div>
                )}

                {/* ── Billing Switch Dialog (reusable component) ── */}
                {user.customer?.customerType === 'BUSINESS' && (
                  <BillingSwitchDialog
                    open={billingSwitchOpen}
                    onClose={() => setBillingSwitchOpen(false)}
                    onConfirm={handleConfirmBillingSwitch}
                    target={billingSwitchTarget}
                    eligibility={switchEligibility ?? null}
                    loadingEligibility={switchEligibilityLoading}
                    loadingSwitch={switchBillingMutation.isPending}
                  />
                )}

                {/* Signup Incomplete card — shown when the user is a
                    BUSINESS_CUSTOMER or PRIVATE_CUSTOMER with NO Customer row
                    attached. This is the orphaned-User-row state from a failed
                    signup (the old "PENDING" badge in the admin list was
                    misleading — the signup actually FAILED, it wasn't awaiting
                    approval). Shows whatever info we DO have (email, phone from
                    user.phone — which the recent backend fix now populates from
                    contactPhone at signup time) and a Delete button so admin
                    can clean up the orphan in-place. */}
                {!user.customer && !user.driver && (user.roles === 'BUSINESS_CUSTOMER' || user.roles === 'PRIVATE_CUSTOMER') && (
                  <Card className="border-rose-200 dark:border-rose-900/50 shadow-lg overflow-hidden">
                    <CardHeader className="border-b border-rose-100 dark:border-rose-900/30 bg-rose-50/50 dark:bg-rose-950/20">
                      <div className="flex items-start justify-between gap-4">
                        <div className="flex items-center gap-3">
                          <AlertTriangle className="w-5 h-5 text-rose-500" />
                          <div>
                            <CardTitle className="text-xl font-black text-rose-700 dark:text-rose-300">Signup Incomplete</CardTitle>
                            <CardDescription className="text-sm mt-1 text-rose-600/80 dark:text-rose-400/80">
                              No customer profile attached — likely a failed signup
                            </CardDescription>
                          </div>
                        </div>
                      </div>
                    </CardHeader>
                    <CardContent className="p-6 sm:p-7 space-y-4">
                      <Alert className="border-rose-200 dark:border-rose-900/50 bg-rose-50 dark:bg-rose-950/20">
                        <AlertTriangle className="w-4 h-4 text-rose-500" />
                        <AlertDescription className="text-sm text-rose-800 dark:text-rose-200">
                          This user row was created but the matching Customer record
                          was never written — typically because the signup failed
                          partway through (e.g. a duplicate business name triggered
                          a unique-constraint violation after the User row was
                          already saved). The dealer cannot retry with the same
                          email until this row is deleted.
                        </AlertDescription>
                      </Alert>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <Label className="text-xs font-bold text-slate-500">Email</Label>
                          <div className="text-sm font-medium flex items-center gap-2 mt-1">
                            <Mail className="w-4 h-4 text-slate-400" />
                            {user.email || '—'}
                          </div>
                        </div>
                        <div>
                          <Label className="text-xs font-bold text-slate-500">Phone</Label>
                          <div className="text-sm font-medium flex items-center gap-2 mt-1">
                            <Phone className="w-4 h-4 text-slate-400" />
                            {(() => {
                              // user.phone is now populated at signup time
                              // (commit e478bfd) from contactPhone, so this
                              // should usually be present for recently-created
                              // orphans. Older orphans (created before the fix)
                              // may still have user.phone=null — show em dash.
                              const displayPhone =
                                user.phone ||
                                user.driver?.phone ||
                                user.customer?.businessPhone ||
                                user.customer?.contactPhone ||
                                user.customer?.phone ||
                                '';
                              return displayPhone || '—';
                            })()}
                          </div>
                        </div>
                        <div>
                          <Label className="text-xs font-bold text-slate-500">Full Name</Label>
                          <div className="text-sm font-medium mt-1">
                            {user.fullName || '—'}
                          </div>
                        </div>
                        <div>
                          <Label className="text-xs font-bold text-slate-500">Signed Up</Label>
                          <div className="text-sm font-medium flex items-center gap-2 mt-1">
                            <Calendar className="w-4 h-4 text-slate-400" />
                            {user.createdAt ? formatDateTime(user.createdAt) : '—'}
                          </div>
                        </div>
                      </div>

                      <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                        <Button
                          onClick={() => openDialog('delete-user')}
                          variant="destructive"
                          className="w-full rounded-xl"
                          disabled={deleteUserMutation.isPending}
                        >
                          <Trash2 className="w-4 h-4 mr-2" />
                          {deleteUserMutation.isPending ? 'Deleting...' : 'Delete Orphaned User'}
                        </Button>
                        <p className="text-xs text-slate-500 mt-2 leading-relaxed">
                          Deletes the User row so the dealer can re-sign-up with
                          the same email. Safe — the backend blocks deletion if
                          any related records (Customer, Driver, deliveries, etc.)
                          exist on this User.
                        </p>
                      </div>
                    </CardContent>
                  </Card>
                )}

                {/* Driver Info */}
                {user.driver && (
                  <Card className="border-slate-200 dark:border-slate-800 shadow-lg overflow-hidden">
                    <CardHeader className="border-b border-slate-100 dark:border-slate-800">
                      <div className="flex items-start justify-between gap-4">
                        <div className="flex items-center gap-3">
                          <Truck className="w-5 h-5 text-sky-500" />
                          <div>
                            <CardTitle className="text-xl font-black">Driver Profile</CardTitle>
                            <CardDescription className="text-sm mt-1">
                              Driver account details
                            </CardDescription>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {editMode === 'none' && (
                            <Button
                              onClick={() => startEditMode('driver')}
                              variant="outline"
                              size="sm"
                              className="rounded-xl"
                            >
                              <Edit className="w-4 h-4 mr-1" />
                              Edit
                            </Button>
                          )}
                          {/* Service-area eligibility — the SAME derived badge
                              the Users table shows (green = ZIP inside the
                              LA-metro polygon, eligible for review only;
                              gray = outside, NOT rejected; amber = zip
                              missing/unresolved, flagged). Stays visible
                              during edits. Never means "approved to drive"
                              — the Status badge next to it keeps that truth. */}
                          <ServiceAreaBadge
                            inArea={user.driver.serviceAreaInArea ?? null}
                            flagged={user.driver.serviceAreaFlagged ?? false}
                            className="text-[10px] px-2.5 py-1"
                          />
                          <StatusBadge
                            status={DRIVER_STATUS_LABELS[user.driver.status]}
                            color={getDriverStatusColor(user.driver.status)}
                            icon={user.driver.status === 'APPROVED' ? CheckCircle : user.driver.status === 'SUSPENDED' ? Ban : user.driver.status === 'MEETING_REQUESTED' ? CalendarClock : Clock}
                          />
                        </div>
                      </div>
                    </CardHeader>

                    <CardContent className="p-6 sm:p-7 space-y-4">
                      {driverConnectStatus?.setupComplete && driverConnectStatus?.nameMatchesProfile === false && (
                        <div className="rounded-2xl border border-amber-200 dark:border-amber-800/40 bg-amber-50 dark:bg-amber-900/10 p-4">
                          <div className="flex items-center gap-2">
                            <AlertTriangle className="h-4 w-4 text-amber-500" />
                            <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                              Stripe name mismatch — should be the legal name
                            </p>
                          </div>
                          <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1">
                            The name this driver entered on Stripe (“{driverConnectStatus?.nameOnStripe || '—'}”) is
                            different from the legal name in our database (“{driverConnectStatus?.profileName || '—'}”).
                            Payouts still go to the driver&apos;s verified bank account, but a mismatched Stripe name
                            can trigger identity-verification payout holds and breaks year-end tax (1099) matching.
                            Ask the driver to open Driver Wallet → “Update bank account or details” and enter their
                            legal name exactly as on their government ID.
                          </p>
                        </div>
                      )}
                      {editMode === 'driver' ? (
                        <form onSubmit={editDriverForm.handleSubmit(handleEditDriver)} className="space-y-4">
                          <div className="space-y-4">
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Phone</Label>
                              <Input
                                {...editDriverForm.register('phone')}
                                className="rounded-xl mt-1"
                                placeholder="Phone"
                              />
                            </div>
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Driver Photo</Label>
                              <div className="flex items-center gap-3 mt-1">
                                {(pendingPhotoUrl || user.driver.selfiePhotoUrl || user.driver.profilePhotoUrl) ? (
                                  <img
                                    src={pendingPhotoUrl || user.driver.selfiePhotoUrl || user.driver.profilePhotoUrl}
                                    alt="Driver photo"
                                    className="w-16 h-16 object-cover rounded-xl border border-slate-200 dark:border-slate-700 cursor-pointer hover:opacity-80 transition-opacity"
                                    onClick={() => openPhotoDialog(
                                      pendingPhotoUrl || user.driver.selfiePhotoUrl || user.driver.profilePhotoUrl || '',
                                      'Driver Photo',
                                      true
                                    )}
                                  />
                                ) : (
                                  <div className="w-16 h-16 rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-600 flex items-center justify-center text-slate-400">
                                    <Camera className="w-5 h-5" />
                                  </div>
                                )}
                                <div className="flex-1">
                                  <p className="text-xs text-slate-500">Click photo to view, download, or update</p>
                                  {photoUpload.isPending && <p className="text-xs text-sky-500 mt-0.5">Uploading new photo...</p>}
                                  {pendingPhotoUrl && !photoUpload.isPending && <p className="text-xs text-green-500 mt-0.5">New photo ready to save</p>}
                                </div>
                              </div>
                            </div>
                            <div>
                              <Label className="text-xs font-bold text-slate-500">
                                Home ZIP Code
                                {editDriverForm.watch('residentialZip') && !/^\d{5}$/.test(editDriverForm.watch('residentialZip')?.trim() || '') && (
                                  <span className="text-red-500 ml-1">*</span>
                                )}
                              </Label>
                              <Input
                                {...editDriverForm.register('residentialZip', {
                                  onChange: () => { if (editDriverForm.getValues('residentialZip')?.trim()) editDriverForm.trigger('residentialZip'); }
                                })}
                                className="rounded-xl mt-1"
                                placeholder="90012"
                                maxLength={5}
                              />
                              {editDriverForm.formState.errors.residentialZip && (
                                <p className="text-xs text-rose-500 mt-1">{editDriverForm.formState.errors.residentialZip.message}</p>
                              )}
                            </div>
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Preferred Radius</Label>
                              <Select
                                value={editDriverForm.watch('preferredRadius') || ''}
                                onValueChange={(value) => editDriverForm.setValue('preferredRadius', value)}
                              >
                                <SelectTrigger className="rounded-xl mt-1">
                                  <SelectValue placeholder="Select radius" />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="25">25 miles</SelectItem>
                                  <SelectItem value="50">50 miles</SelectItem>
                                  <SelectItem value="75">75 miles</SelectItem>
                                  <SelectItem value="100">100 miles</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>
                          </div>
                          <div className="flex justify-end gap-2 pt-4">
                            <Button
                              type="button"
                              variant="outline"
                              onClick={cancelEditMode}
                              className="rounded-xl"
                            >
                              <XIcon className="w-4 h-4 mr-1" />
                              Cancel
                            </Button>
                            <Button
                              type="submit"
                              className="rounded-xl"
                              disabled={adminUpdateUserMutation.isPending}
                            >
                              <Save className="w-4 h-4 mr-1" />
                              {adminUpdateUserMutation.isPending ? 'Saving...' : 'Save Changes'}
                            </Button>
                          </div>
                        </form>
                      ) : (
                        <>
                          {user.driver.location && (
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Location</Label>
                              <div className="text-sm space-y-1">
                                {user.driver.location.homeBaseCity && (
                                  <div className="flex items-center gap-2">
                                    <MapPin className="w-4 h-4 text-slate-400" />
                                    {user.driver.location.homeBaseCity}, {user.driver.location.homeBaseState}
                                  </div>
                                )}
                                <div className="text-xs text-slate-400">
                                  Last updated: {formatDateTime(user.driver.location.currentAt)}
                                </div>
                              </div>
                            </div>
                          )}
                          {user.driver.residentialZip && (
                            <div>
                              <Label className="text-xs font-bold text-slate-500">ZIP Code</Label>
                              <div className="text-sm">
                                <div className="flex items-center gap-2">
                                  <MapPin className="w-4 h-4 text-slate-400" />
                                  <span className={cn(
                                    // Green ZIP = home ZIP sits inside the
                                    // service-area polygon (same truth as the
                                    // eligibility badge in the card header).
                                    user.driver.serviceAreaInArea === true &&
                                      'font-semibold text-emerald-600 dark:text-emerald-400',
                                  )}>
                                    {user.driver.residentialZip}
                                  </span>
                                </div>
                              </div>
                            </div>
                          )}
                          {user.driver.preferences && (
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Preferences</Label>
                              <div className="text-sm">
                                {user.driver.preferences.city && (
                                  <span className="mr-4">City: {user.driver.preferences.city}</span>
                                )}
                                {user.driver.preferences.radiusMiles && (
                                  <span>Radius: {user.driver.preferences.radiusMiles} miles</span>
                                )}
                              </div>
                              {(user.driver.preferences.minPayoutPerJob != null ||
                                user.driver.preferences.minPayoutPerMile != null ||
                                user.driver.preferences.maxTripDistanceMiles != null) && (
                                <div className="text-sm mt-1">
                                  <span className="font-bold">
                                    Pay minimums (driver-set):
                                  </span>{' '}
                                  {user.driver.preferences.minPayoutPerJob != null && (
                                    <span className="mr-3">
                                      ≥ ${user.driver.preferences.minPayoutPerJob}/job
                                    </span>
                                  )}
                                  {user.driver.preferences.minPayoutPerMile != null && (
                                    <span className="mr-3">
                                      ≥ ${user.driver.preferences.minPayoutPerMile}/mi
                                    </span>
                                  )}
                                  {user.driver.preferences.maxTripDistanceMiles != null && (
                                    <span>
                                      ≤ {user.driver.preferences.maxTripDistanceMiles} mi
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                          {payoutHistory?.items && payoutHistory.items.length > 0 && (
                            <div>
                              <Label className="text-xs font-bold text-slate-500">
                                Pay-minimum change history (AB5)
                              </Label>
                              <div className="mt-1 space-y-1 max-h-40 overflow-y-auto">
                                {payoutHistory.items.map((row) => (
                                  <div
                                    key={row.id}
                                    className="text-xs text-slate-600 dark:text-slate-400"
                                  >
                                    {new Date(row.createdAt).toLocaleDateString()}:{' '}
                                    {row.minPayoutPerJob != null
                                      ? `≥ $${row.minPayoutPerJob}/job`
                                      : 'no per-job minimum'}
                                    {row.minPayoutPerMile != null
                                      ? `, ≥ $${row.minPayoutPerMile}/mi`
                                      : ''}
                                    {row.maxTripDistanceMiles != null
                                      ? `, ≤ ${row.maxTripDistanceMiles} mi`
                                      : ''}
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                          {user.driver.alerts && (
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Alerts</Label>
                              <div className="flex gap-2 mt-1">
                                {user.driver.alerts.emailEnabled && (
                                  <Badge variant="outline" className="text-xs">Email</Badge>
                                )}
                                {user.driver.alerts.smsEnabled && (
                                  <Badge variant="outline" className="text-xs">SMS</Badge>
                                )}
                              </div>
                            </div>
                          )}
                          {/* Date of Birth */}
                          {user.driver.dateOfBirth && (
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Date of Birth</Label>
                              <div className="text-sm flex items-center gap-2 mt-1">
                                <CalendarDays className="w-4 h-4 text-slate-400" />
                                {formatDateUTC(user.driver.dateOfBirth)}
                              </div>
                            </div>
                          )}
                          {/* SSN — masked by default; revealing decrypts the stored
                              ciphertext through the audit-logged reveal endpoint.
                              Drivers registered before encrypted storage have no
                              full SSN on file (only the last 4 was ever kept). */}
                          {user.driver.ssnLastFour && (
                            <div>
                              <Label className="text-xs font-bold text-slate-500">SSN</Label>
                              <div className="text-sm flex items-center gap-2 mt-1">
                                <ShieldCheck className="w-4 h-4 text-slate-400" />
                                <span className="font-mono tracking-wider">
                                  {!ssnVisible || ssnRevealQuery.isLoading
                                    ? `•••-••-${user.driver.ssnLastFour.slice(-4)}`
                                    : ssnRevealQuery.data?.available && ssnRevealQuery.data.ssn
                                      ? ssnRevealQuery.data.ssn
                                      : `•••-••-${user.driver.ssnLastFour.slice(-4)}`}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setSsnVisible(!ssnVisible)}
                                  className="ml-1 p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                                  title={ssnVisible ? 'Hide SSN' : 'Reveal full SSN (audit-logged)'}
                                >
                                  {ssnVisible ? (
                                    <EyeOff className="w-4 h-4 text-slate-400" />
                                  ) : (
                                    <Eye className="w-4 h-4 text-slate-400" />
                                  )}
                                </button>
                              </div>
                              {ssnVisible && ssnRevealQuery.isLoading && (
                                <p className="text-[10px] text-slate-400 mt-1">Decrypting…</p>
                              )}
                              {ssnVisible && !ssnRevealQuery.isLoading && ssnRevealQuery.data && !ssnRevealQuery.data.available && (
                                <p className="text-[11px] text-amber-600 mt-1">
                                  {ssnRevealQuery.data.message}
                                </p>
                              )}
                              {ssnVisible && !ssnRevealQuery.isLoading && ssnRevealQuery.data?.available && (
                                <p className="text-[10px] text-slate-400 mt-1">
                                  Full SSN decrypted for background checking — this reveal is audit-logged.
                                </p>
                              )}
                              {ssnVisible && !ssnRevealQuery.isLoading && ssnRevealQuery.isError && (
                                <p className="text-[11px] text-red-500 mt-1">
                                  Could not load the full SSN — please try again.
                                </p>
                              )}
                            </div>
                          )}
                          {/* License Info */}
                          {(user.driver.licenseNumber || user.driver.licenseState) && (
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Driver's License</Label>
                              <div className="text-sm space-y-1 mt-1">
                                {user.driver.licenseNumber && (
                                  <div className="flex items-center gap-2">
                                    <CreditCard className="w-4 h-4 text-slate-400" />
                                    <span>Number: <span className="font-mono">{user.driver.licenseNumber}</span></span>
                                  </div>
                                )}
                                {user.driver.licenseState && (
                                  <div className="flex items-center gap-2">
                                    <MapPin className="w-4 h-4 text-slate-400" />
                                    <span>State: {user.driver.licenseState}</span>
                                  </div>
                                )}
                              </div>
                            </div>
                          )}
                          {/* License Photos */}
                          {(user.driver.licenseFrontUrl || user.driver.licenseBackUrl) && (
                            <div>
                              <Label className="text-xs font-bold text-slate-500">License Photos</Label>
                              <div className="flex gap-4 mt-2">
                                <div>
                                  <span className="text-[10px] font-bold uppercase tracking-widest text-slate-400 block mb-1.5">Front</span>
                                  {user.driver.licenseFrontUrl ? (
                                    <img
                                      src={user.driver.licenseFrontUrl}
                                      alt="License front"
                                      className="w-32 h-20 object-cover rounded-xl border border-slate-200 dark:border-slate-700 cursor-pointer hover:opacity-80 transition-opacity"
                                      onClick={() => openPhotoDialog(user.driver.licenseFrontUrl!, 'License Front', false)}
                                    />
                                  ) : (
                                    <div className="w-32 h-20 rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-600 flex flex-col items-center justify-center text-slate-400">
                                      <Camera className="w-5 h-5 mb-0.5" />
                                      <span className="text-[10px]">No image</span>
                                    </div>
                                  )}
                                </div>
                                <div>
                                  <span className="text-[10px] font-bold uppercase tracking-widest text-slate-400 block mb-1.5">Back</span>
                                  {user.driver.licenseBackUrl ? (
                                    <img
                                      src={user.driver.licenseBackUrl}
                                      alt="License back"
                                      className="w-32 h-20 object-cover rounded-xl border border-slate-200 dark:border-slate-700 cursor-pointer hover:opacity-80 transition-opacity"
                                      onClick={() => openPhotoDialog(user.driver.licenseBackUrl!, 'License Back', false)}
                                    />
                                  ) : (
                                    <div className="w-32 h-20 rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-600 flex flex-col items-center justify-center text-slate-400">
                                      <Camera className="w-5 h-5 mb-0.5" />
                                      <span className="text-[10px]">No image</span>
                                    </div>
                                  )}
                                </div>
                              </div>
                            </div>
                          )}
                          {/* Residential Address */}
                          {(user.driver.residentialAddressLine1 || user.driver.residentialCity) && (
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Residential Address</Label>
                              <div className="text-sm flex items-start gap-2 mt-1">
                                <Home className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
                                <span>
                                  {user.driver.residentialAddressLine1}
                                  {user.driver.residentialAddressLine2 && `, ${user.driver.residentialAddressLine2}`}
                                  {user.driver.residentialCity && (
                                    <><br />{user.driver.residentialCity}{user.driver.residentialState ? `, ${user.driver.residentialState}` : ''}{user.driver.residentialZip ? ` ${user.driver.residentialZip}` : ''}</>
                                  )}
                                </span>
                              </div>
                            </div>
                          )}
                          {/* Driver Photo */}
                          <div>
                            <Label className="text-xs font-bold text-slate-500">Driver Photo</Label>
                            <div className="mt-2">
                              {(user.driver.selfiePhotoUrl || user.driver.profilePhotoUrl) ? (
                                <img
                                  src={pendingPhotoUrl || user.driver.selfiePhotoUrl || user.driver.profilePhotoUrl}
                                  alt="Driver photo"
                                  className="w-32 h-32 object-cover rounded-2xl border border-slate-200 dark:border-slate-700 cursor-pointer hover:opacity-80 transition-opacity"
                                  onClick={() => openPhotoDialog(
                                    pendingPhotoUrl || user.driver.selfiePhotoUrl || user.driver.profilePhotoUrl || '',
                                    'Driver Photo',
                                    true
                                  )}
                                />
                              ) : (
                                <div className="w-32 h-32 rounded-2xl border-2 border-dashed border-slate-300 dark:border-slate-600 flex flex-col items-center justify-center text-slate-400">
                                  <Camera className="w-6 h-6 mb-1" />
                                  <span className="text-[10px]">No photo</span>
                                </div>
                              )}
                              {photoUpload.isPending && <p className="text-xs text-sky-500 mt-1">Uploading...</p>}
                              {pendingPhotoUrl && !photoUpload.isPending && <p className="text-xs text-green-500 mt-1">New photo ready to save</p>}
                            </div>
                          </div>
                          {/* ── Funnel dates — how this driver entered ──
                              All stages shown side by side, never swapped:
                              Signed up = the date the user record was
                              created (self-signup, or the admin creating
                              the invite from the waitlist); Invited = the
                              date an admin sent the signup invite (absent
                              for self-signup drivers); Complete
                              registration = the date he submitted the full
                              onboarding (license, selfie, SSN, address);
                              Approved = the date the admin approved him. */}
                          <div>
                            <Label className="text-xs font-bold text-slate-500">Signed up</Label>
                            <div className="text-sm">{formatDate(user.createdAt)}</div>
                          </div>
                          {user.driver.invitedAt && (
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Invited</Label>
                              <div className="text-sm">{formatDate(user.driver.invitedAt)}</div>
                            </div>
                          )}
                          {user.driver.onboardingCompletedAt && (
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Complete registration</Label>
                              <div className="text-sm">{formatDate(user.driver.onboardingCompletedAt)}</div>
                            </div>
                          )}
                          {/* Last updated — when the onboarding details last
                              changed (initial completion, or a later
                              self-service edit from the license edit page)
                              and who did it: the actor's email, so the admin
                              can tell a driver's own edit from any other
                              writer. Hidden for rows that predate the stamp. */}
                          {user.driver.lastOnboardingUpdateAt && (
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Last updated</Label>
                              <div className="text-sm">
                                {formatDateTime(user.driver.lastOnboardingUpdateAt)}
                                {user.driver.lastOnboardingUpdateBy && (
                                  <span className="text-xs text-slate-500 dark:text-slate-400">
                                    {' '}by {user.driver.lastOnboardingUpdateBy}
                                  </span>
                                )}
                              </div>
                            </div>
                          )}
                          {user.driver.approvedAt && (
                            <div>
                              <Label className="text-xs font-bold text-slate-500">Approved</Label>
                              <div className="text-sm">{formatDate(user.driver.approvedAt)}</div>
                            </div>
                          )}
                          <Separator />
                          {/* ── Referral section ──
                              Shows the referral relationship if this driver was referred
                              by another driver. Displays: referrer name + email, the
                              referral code used, the referral status, the trigger type
                              + trip progress, the reward amount, and the paid date.
                              Hidden entirely if the driver signed up without a referral
                              code (referredBy = null). */}
                          {user.driver.referredBy && (
                            <div className="space-y-3">
                              <div className="flex items-center gap-2">
                                <Gift className="w-4 h-4 text-emerald-500" />
                                <span className="text-xs font-black uppercase tracking-widest text-slate-500">
                                  Referral
                                </span>
                              </div>
                              <div className="grid grid-cols-2 gap-4 p-4 rounded-2xl bg-emerald-50/50 dark:bg-emerald-900/5 border border-emerald-100 dark:border-emerald-900/20">
                                <div>
                                  <Label className="text-xs font-bold text-slate-500">Referred by</Label>
                                  <div className="text-sm font-semibold text-slate-900 dark:text-white">
                                    {/* referrer is nullable (customer referrals, or the referring
                                        driver was deleted → ON DELETE SET NULL) — never assume. */}
                                    {user.driver.referredBy.referrer?.user?.fullName || 'Unknown'}
                                  </div>
                                  {user.driver.referredBy.referrer?.user?.email && (
                                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                      {user.driver.referredBy.referrer.user.email}
                                    </div>
                                  )}
                                </div>
                                <div>
                                  <Label className="text-xs font-bold text-slate-500">Code used</Label>
                                  <div className="text-sm font-mono font-bold text-slate-900 dark:text-white">
                                    {user.driver.referredBy.referralCode}
                                  </div>
                                </div>
                                <div>
                                  <Label className="text-xs font-bold text-slate-500">Status</Label>
                                  <div className="mt-1">
                                    <Badge
                                      variant="outline"
                                      className={cn(
                                        'text-[10px] px-2 py-0.5 rounded-full font-bold border',
                                        user.driver.referredBy.status === 'REWARD_PAID' && 'bg-emerald-50 dark:bg-emerald-900/20 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300',
                                        user.driver.referredBy.status === 'EXPIRED' && 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800 text-red-700 dark:text-red-300',
                                        user.driver.referredBy.status === 'PENDING' && 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400',
                                        !['REWARD_PAID', 'EXPIRED', 'PENDING'].includes(user.driver.referredBy.status) && 'bg-amber-50 dark:bg-amber-900/20 border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300',
                                      )}
                                    >
                                      {user.driver.referredBy.status}
                                    </Badge>
                                  </div>
                                </div>
                                <div>
                                  <Label className="text-xs font-bold text-slate-500">Trigger</Label>
                                  <div className="text-sm text-slate-700 dark:text-slate-300">
                                    {user.driver.referredBy.rewardTrigger === 'ON_APPROVED'
                                      ? 'On first approval'
                                      : `${user.driver.referredBy.tripsCompleted} / ${user.driver.referredBy.requiredDeliveries} deliveries`}
                                  </div>
                                </div>
                                {user.driver.referredBy.referredGetsReward && user.driver.referredBy.referredRewardAmount != null && (
                                  <div>
                                    <Label className="text-xs font-bold text-slate-500">Referred reward</Label>
                                    <div className="text-sm font-bold text-emerald-700 dark:text-emerald-300">
                                      ${user.driver.referredBy.referredRewardAmount.toFixed(2)}
                                      {user.driver.referredBy.referredRewardPaidAt && (
                                        <span className="text-[11px] text-slate-500 dark:text-slate-400 font-normal ml-1">
                                          paid {formatDate(user.driver.referredBy.referredRewardPaidAt)}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                )}
                                {user.driver.referredBy.expiresAt && (
                                  <div>
                                    <Label className="text-xs font-bold text-slate-500">Expires</Label>
                                    <div className="text-sm text-slate-700 dark:text-slate-300">
                                      {formatDate(user.driver.referredBy.expiresAt)}
                                    </div>
                                  </div>
                                )}
                                <div>
                                  <Label className="text-xs font-bold text-slate-500">Applied</Label>
                                  <div className="text-sm text-slate-700 dark:text-slate-300">
                                    {formatDate(user.driver.referredBy.createdAt)}
                                  </div>
                                </div>
                              </div>
                            </div>
                          )}
                          <Separator />
                          <div className="grid grid-cols-2 gap-4">
                            <KpiCard label="Assignments" value={user.driver._count.assignments} />
                            <KpiCard label="Ratings" value={user.driver._count.ratingsReceived} icon={Star} />
                            <KpiCard label="Payouts" value={user.driver._count.payouts} icon={DollarSign} />
                            <KpiCard label="Districts" value={user.driver._count.districts} icon={Map} />
                          </div>
                        </>
                      )}
                    </CardContent>
                  </Card>
                )}

                {/* No Customer/Driver — generic fallback for ADMIN users or
                    any role that legitimately has no profile. For orphaned
                    BUSINESS_CUSTOMER/PRIVATE_CUSTOMER users (failed signups),
                    the "Signup Incomplete" card above renders instead with a
                    Delete action — so we exclude those roles here to avoid
                    showing two cards at once. */}
                {!user.customer && !user.driver && user.roles !== 'BUSINESS_CUSTOMER' && user.roles !== 'PRIVATE_CUSTOMER' && (
                  <Card className="border-slate-200 dark:border-slate-800 shadow-lg">
                    <CardContent className="p-6 text-center">
                      <User className="w-10 h-10 text-slate-300 mx-auto mb-3" />
                      <p className="text-slate-500 text-sm">No customer or driver profile associated</p>
                    </CardContent>
                  </Card>
                )}
              </div>
            </section>

            {/* Recent Admin Actions */}
            {user.recentAdminActions.length > 0 && (
              <section className="mt-6">
                <Card className="border-slate-200 dark:border-slate-800 shadow-lg overflow-hidden">
                  <CardHeader className="border-b border-slate-100 dark:border-slate-800">
                    <div className="flex items-center gap-3">
                      <History className="w-5 h-5 text-primary" />
                      <div>
                        <CardTitle className="text-xl font-black">Recent Admin Actions</CardTitle>
                        <CardDescription className="text-sm mt-1">
                          Audit trail for this user
                        </CardDescription>
                      </div>
                    </div>
                  </CardHeader>

                  <CardContent className="p-0">
                    <Table>
                      <TableHeader className="bg-slate-50 dark:bg-slate-950">
                        <TableRow>
                          <TableHead className="text-[11px] font-black uppercase tracking-widest text-slate-500">
                            Time
                          </TableHead>
                          <TableHead className="text-[11px] font-black uppercase tracking-widest text-slate-500">
                            Action
                          </TableHead>
                          <TableHead className="text-[11px] font-black uppercase tracking-widest text-slate-500">
                            Admin
                          </TableHead>
                          <TableHead className="text-[11px] font-black uppercase tracking-widest text-slate-500">
                            Email
                          </TableHead>
                          <TableHead className="text-[11px] font-black uppercase tracking-widest text-slate-500">
                            Reason
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {user.recentAdminActions.map((action) => (
                          <TableRow key={action.id} className="hover:bg-primary/5 transition">
                            <TableCell className="px-5 py-4 text-sm font-extrabold text-slate-900 dark:text-white font-mono">
                              {formatDateTime(action.createdAt)}
                            </TableCell>
                            <TableCell className="px-5 py-4">
                              <Badge variant="outline" className="text-xs font-bold">
                                {adminActionLabel(action)}
                              </Badge>
                            </TableCell>
                            <TableCell className="px-5 py-4 text-sm font-bold text-slate-700 dark:text-slate-300">
                              {action.actor
                                ? action.actor.fullName
                                : action.actorType === 'SYSTEM'
                                  ? 'System'
                                  : '—'}
                            </TableCell>
                            <TableCell className="px-5 py-4 text-sm font-mono text-slate-600 dark:text-slate-400">
                              {action.actor?.email || '—'}
                            </TableCell>
                            <TableCell className="px-5 py-4 text-sm text-slate-600 dark:text-slate-400">
                              {action.reason || '—'}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </CardContent>
                </Card>
              </section>
            )}
          </>
        )}
      </main>

      {/* Action Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="rounded-2xl max-w-md">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold">
              {dialogAction === 'approve-customer' && 'Approve Customer'}
              {dialogAction === 'reject-customer' && 'Reject Customer'}
              {dialogAction === 'suspend-customer' && 'Suspend Customer'}
              {dialogAction === 'unsuspend-customer' && 'Unsuspend Customer'}
              {dialogAction === 'invite-driver' && 'Invite Driver'}
              {dialogAction === 'resend-invite-driver' && 'Resend Invite'}
              {dialogAction === 'approve-driver' && 'Approve Driver'}
              {dialogAction === 'reject-driver' && 'Reject Driver'}
              {dialogAction === 'hold-driver' && 'Put Driver On Hold'}
              {dialogAction === 'release-driver-hold' && 'Release Hold'}
              {dialogAction === 'suspend-driver' && 'Suspend Driver'}
              {dialogAction === 'unsuspend-driver' && 'Unsuspend Driver'}
              {dialogAction === 'delete-user' && 'Delete Orphaned User'}
            </DialogTitle>
            <DialogDescription>
              {dialogAction === 'approve-customer' && `Approve ${user?.fullName} as a customer? They will be able to create deliveries.`}
              {dialogAction === 'reject-customer' && `Reject ${user?.fullName}'s customer application?`}
              {dialogAction === 'suspend-customer' && `Suspend ${user?.fullName}'s customer account? They will not be able to create deliveries.`}
              {dialogAction === 'unsuspend-customer' && `Restore ${user?.fullName}'s customer account? They will be able to create deliveries again.`}
              {dialogAction === 'invite-driver' && `Invite ${user?.fullName} to complete their driver application? They will receive an email with instructions.`}
              {dialogAction === 'resend-invite-driver' && `Resend the invitation email to ${user?.email}? A new onboarding link will be generated.`}
              {dialogAction === 'approve-driver' && `Approve ${user?.fullName} as a driver? They will be able to accept delivery assignments.`}
              {dialogAction === 'reject-driver' && `Reject ${user?.fullName}'s driver application?`}
              {dialogAction === 'hold-driver' && `Put ${user?.fullName}'s driver application on hold? The applicant will not be notified.`}
              {dialogAction === 'release-driver-hold' && `Release ${user?.fullName}'s hold? They will be restored to their previous application stage.`}
              {dialogAction === 'suspend-driver' && `Suspend ${user?.fullName}'s driver account? They will not be able to accept deliveries.`}
              {dialogAction === 'unsuspend-driver' && `Restore ${user?.fullName}'s driver account? They will be able to accept deliveries again.`}
              {dialogAction === 'delete-user' && `Permanently delete ${user?.email}? This removes the User row so the dealer can re-sign-up with the same email.`}
            </DialogDescription>
          </DialogHeader>

          {/* Approve Customer Confirmation */}
          {dialogAction === 'approve-customer' && (
            <div className="space-y-4">
              <div className="p-3 bg-emerald-50 dark:bg-emerald-900/20 rounded-xl">
                <div className="text-sm text-emerald-700 dark:text-emerald-300">
                  The customer will receive an email notification and be able to create deliveries.
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={closeDialog} className="rounded-xl">
                  Cancel
                </Button>
                <Button
                  onClick={handleApproveCustomer}
                  className="rounded-xl bg-emerald-600 hover:bg-emerald-700"
                  disabled={approveCustomerMutation.isPending}
                >
                  {approveCustomerMutation.isPending ? 'Approving...' : 'Approve Customer'}
                </Button>
              </DialogFooter>
            </div>
          )}

          {/* Reject Customer Form */}
          {dialogAction === 'reject-customer' && (
            <form onSubmit={rejectForm.handleSubmit(handleRejectCustomer)} className="space-y-4">
              <div>
                <Label className="text-sm font-medium">Reason for rejection</Label>
                <Textarea
                  {...rejectForm.register('reason')}
                  placeholder="Enter reason..."
                  className="mt-1.5 rounded-xl"
                  rows={3}
                />
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={closeDialog} className="rounded-xl">
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="destructive"
                  className="rounded-xl"
                  disabled={rejectCustomerMutation.isPending}
                >
                  {rejectCustomerMutation.isPending ? 'Rejecting...' : 'Reject Application'}
                </Button>
              </DialogFooter>
            </form>
          )}

          {/* Approve Driver Confirmation */}
          {dialogAction === 'approve-driver' && (
            <div className="space-y-4">
              <div className="p-3 bg-emerald-50 dark:bg-emerald-900/20 rounded-xl">
                <div className="text-sm text-emerald-700 dark:text-emerald-300">
                  The driver will receive an email notification and be able to accept delivery assignments.
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={closeDialog} className="rounded-xl">
                  Cancel
                </Button>
                <Button
                  onClick={handleApproveDriver}
                  className="rounded-xl bg-emerald-600 hover:bg-emerald-700"
                  disabled={approveDriverMutation.isPending}
                >
                  {approveDriverMutation.isPending ? 'Approving...' : 'Approve Driver'}
                </Button>
              </DialogFooter>
            </div>
          )}

          {/* Invite Driver Confirmation */}
          {dialogAction === 'invite-driver' && (
            <div className="space-y-4">
              <div className="p-3 bg-sky-50 dark:bg-sky-900/20 rounded-xl">
                <div className="text-sm text-sky-700 dark:text-sky-300">
                  This will send an email to {user?.email} with instructions to complete their driver application.
                  They will be moved from <b>Waitlisted</b> to <b>Invited</b> status.
                </div>
              </div>
              <div className="flex justify-end gap-3">
                <Button variant="outline" onClick={closeDialog} className="rounded-2xl">Cancel</Button>
                <Button onClick={handleInviteDriver} disabled={inviteDriverMutation.isPending} className="rounded-2xl bg-sky-600 hover:bg-sky-700 text-white">
                  {inviteDriverMutation.isPending ? 'Inviting...' : 'Send Invite'}
                </Button>
              </div>
            </div>
          )}

          {/* Resend Invite Driver Confirmation */}
          {dialogAction === 'resend-invite-driver' && (
            <div className="space-y-4">
              <div className="p-3 bg-sky-50 dark:bg-sky-900/20 rounded-xl">
                <div className="text-sm text-sky-700 dark:text-sky-300">
                  A new onboarding link will be generated and sent to {user?.email}.
                  The previous link will no longer work.
                </div>
              </div>
              <div className="flex justify-end gap-3">
                <Button variant="outline" onClick={closeDialog} className="rounded-2xl">Cancel</Button>
                <Button onClick={handleResendInviteDriver} disabled={resendInviteDriverMutation.isPending} className="rounded-2xl bg-sky-600 hover:bg-sky-700 text-white">
                  {resendInviteDriverMutation.isPending ? 'Sending...' : 'Resend Invite'}
                </Button>
              </div>
            </div>
          )}

          {/* Reject Driver Form */}
          {dialogAction === 'reject-driver' && (
            <form onSubmit={rejectForm.handleSubmit(handleRejectDriver)} className="space-y-4">
              <div>
                <Label className="text-sm font-medium">Reason for rejection</Label>
                <Textarea
                  {...rejectForm.register('reason')}
                  placeholder="Enter reason..."
                  className="mt-1.5 rounded-xl"
                  rows={3}
                />
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={closeDialog} className="rounded-xl">
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="destructive"
                  className="rounded-xl"
                  disabled={rejectDriverMutation.isPending}
                >
                  {rejectDriverMutation.isPending ? 'Rejecting...' : 'Reject Application'}
                </Button>
              </DialogFooter>
            </form>
          )}

          {/* Hold Driver Form — optional reason; SILENT (no email to the
              applicant). Hold = internal pipeline state (oversupply / region
              not launched), not a decision the applicant must hear about. */}
          {dialogAction === 'hold-driver' && (
            <form onSubmit={holdForm.handleSubmit(handleHoldDriver)} className="space-y-4">
              <div className="p-3 bg-amber-50 dark:bg-amber-900/20 rounded-xl">
                <div className="text-sm text-amber-700 dark:text-amber-300">
                  The applicant will NOT be notified. Their record stays in the system — you can Release Hold (back to their previous stage) or Reject later from this page. Both actions are logged in the audit trail.
                </div>
              </div>
              <div>
                <Label className="text-sm font-medium">Reason for hold (optional)</Label>
                <Textarea
                  {...holdForm.register('reason')}
                  placeholder="e.g. Too many drivers in this area right now — revisit when demand grows"
                  className="mt-1.5 rounded-xl"
                  rows={3}
                />
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={closeDialog} className="rounded-xl">
                  Cancel
                </Button>
                <Button
                  type="submit"
                  className="rounded-xl bg-amber-500 hover:bg-amber-600 text-white"
                  disabled={holdDriverMutation.isPending}
                >
                  {holdDriverMutation.isPending ? 'Putting on hold...' : 'Put On Hold'}
                </Button>
              </DialogFooter>
            </form>
          )}

          {/* Release Hold Confirmation — restores the pre-hold funnel stage
              (heldFromStatus). Silent like the hold itself. */}
          {dialogAction === 'release-driver-hold' && (
            <div className="space-y-4">
              <div className="p-3 bg-emerald-50 dark:bg-emerald-900/20 rounded-xl">
                <div className="text-sm text-emerald-700 dark:text-emerald-300">
                  {user?.driver?.heldFromStatus
                    ? `${user?.fullName} will be restored to "${DRIVER_STATUS_LABELS[user.driver.heldFromStatus]}".`
                    : `${user?.fullName} will be restored to "Waitlisted".`}{' '}
                  The applicant will not be notified. The release is recorded in the audit log.
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={closeDialog} className="rounded-xl">
                  Cancel
                </Button>
                <Button
                  onClick={handleReleaseDriverHold}
                  className="rounded-xl bg-emerald-600 hover:bg-emerald-700"
                  disabled={releaseDriverHoldMutation.isPending}
                >
                  {releaseDriverHoldMutation.isPending ? 'Releasing...' : 'Release Hold'}
                </Button>
              </DialogFooter>
            </div>
          )}

          {/* Suspend Customer Form */}
          {dialogAction === 'suspend-customer' && (
            <form onSubmit={suspendForm.handleSubmit(handleSuspendCustomer)} className="space-y-4">
              <div>
                <Label className="text-sm font-medium">Reason for suspension</Label>
                <Textarea
                  {...suspendForm.register('reason')}
                  placeholder="Enter reason..."
                  className="mt-1.5 rounded-xl"
                  rows={3}
                />
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={closeDialog} className="rounded-xl">
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="destructive"
                  className="rounded-xl"
                  disabled={suspendCustomerMutation.isPending}
                >
                  {suspendCustomerMutation.isPending ? 'Suspending...' : 'Suspend Customer'}
                </Button>
              </DialogFooter>
            </form>
          )}

          {/* Unsuspend Customer Confirmation */}
          {dialogAction === 'unsuspend-customer' && (
            <div className="space-y-4">
              <div className="p-3 bg-emerald-50 dark:bg-emerald-900/20 rounded-xl">
                <div className="text-sm text-emerald-700 dark:text-emerald-300">
                  The customer will be able to create deliveries again.
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={closeDialog} className="rounded-xl">
                  Cancel
                </Button>
                <Button
                  onClick={handleUnsuspendCustomer}
                  className="rounded-xl bg-emerald-600 hover:bg-emerald-700"
                  disabled={unsuspendCustomerMutation.isPending}
                >
                  {unsuspendCustomerMutation.isPending ? 'Restoring...' : 'Restore Customer'}
                </Button>
              </DialogFooter>
            </div>
          )}

          {/* Suspend Driver Form */}
          {dialogAction === 'suspend-driver' && (
            <form onSubmit={suspendForm.handleSubmit(handleSuspendDriver)} className="space-y-4">
              <div>
                <Label className="text-sm font-medium">Reason for suspension</Label>
                <Textarea
                  {...suspendForm.register('reason')}
                  placeholder="Enter reason..."
                  className="mt-1.5 rounded-xl"
                  rows={3}
                />
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={closeDialog} className="rounded-xl">
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="destructive"
                  className="rounded-xl"
                  disabled={suspendDriverMutation.isPending}
                >
                  {suspendDriverMutation.isPending ? 'Suspending...' : 'Suspend Driver'}
                </Button>
              </DialogFooter>
            </form>
          )}

          {/* Unsuspend Driver Confirmation */}
          {dialogAction === 'unsuspend-driver' && (
            <div className="space-y-4">
              <div className="p-3 bg-emerald-50 dark:bg-emerald-900/20 rounded-xl">
                <div className="text-sm text-emerald-700 dark:text-emerald-300">
                  The driver will be able to accept delivery assignments again.
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={closeDialog} className="rounded-xl">
                  Cancel
                </Button>
                <Button
                  onClick={handleUnsuspendDriver}
                  className="rounded-xl bg-emerald-600 hover:bg-emerald-700"
                  disabled={unsuspendDriverMutation.isPending}
                >
                  {unsuspendDriverMutation.isPending ? 'Restoring...' : 'Restore Driver'}
                </Button>
              </DialogFooter>
            </div>
          )}

          {/* Delete Orphaned User Confirmation — only orphaned users (no
              Customer/Driver attached) reach this dialog via the
              "Signup Incomplete" card's Delete button. The backend's
              UserPolicyService.beforeDelete double-checks and blocks deletion
              if any related records exist, so this is safe even if the UI
              state is stale. */}
          {dialogAction === 'delete-user' && (
            <div className="space-y-4">
              <div className="p-3 bg-rose-50 dark:bg-rose-950/20 rounded-xl">
                <div className="text-sm text-rose-700 dark:text-rose-300">
                  This will permanently delete the User row for <strong>{user?.email}</strong>.
                  The dealer will be able to sign up again with the same email afterwards.
                  This action cannot be undone.
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={closeDialog} className="rounded-xl">
                  Cancel
                </Button>
                <Button
                  onClick={handleDeleteUser}
                  variant="destructive"
                  className="rounded-xl"
                  disabled={deleteUserMutation.isPending}
                >
                  {deleteUserMutation.isPending ? 'Deleting...' : 'Delete User'}
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Photo Viewer Dialog */}
      <PhotoDialog
        open={photoDialogOpen}
        onOpenChange={setPhotoDialogOpen}
        src={photoDialogSrc}
        title={photoDialogTitle}
        showDownload={true}
        showUpdate={photoDialogCanUpdate}
        uploading={photoUpload.uploading}
        onDownload={(src, title) => downloadImageAsFile(src, title.toLowerCase().replace(/\s+/g, '-'))}
        onUpdate={() => {
          setPhotoDialogOpen(false);
          setTimeout(() => photoUpload.inputRef.current?.click(), 100);
        }}
      />
      {photoUpload.HiddenFileInput}

      {/* Request Meeting — reusable dialog (shared with the Users table).
          Sends the composed email + MEETING_REQUESTED flip in one backend
          transaction; a failed email changes nothing. When the driver is
          already Meeting Requested the dialog switches to its "Resend"
          copy and the same endpoint sends the mail again. */}
      <RequestMeetingDialog
        open={requestMeetingOpen}
        onOpenChange={setRequestMeetingOpen}
        driverName={user?.fullName}
        mode={user?.driver?.status === 'MEETING_REQUESTED' ? 'resend' : 'request'}
        pending={requestMeetingMutation.isPending}
        onConfirm={handleRequestMeeting}
      />

      <footer className="bg-white dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 pt-10 pb-10">
        <div className="max-w-[1440px] mx-auto px-6 lg:px-8">
          <div className="flex flex-col md:flex-row justify-between items-center gap-4">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl overflow-hidden bg-black border border-slate-200">
                <img
                  src="/assets/101drivers-logo.jpg"
                  alt="101 Drivers logo"
                  className="w-full h-full object-cover"
                />
              </div>
              <p className="text-sm font-bold text-slate-600 dark:text-slate-300">
                Admin Console • User Details
              </p>
            </div>
            <p className="text-xs text-slate-500 font-medium">
              © 2026 101 Drivers Inc. All rights reserved.
            </p>
          </div>
        </div>
      </footer>
    </div>
  );
}
