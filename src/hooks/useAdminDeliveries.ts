// Hooks for admin deliveries API
import { useDataQuery, useDataMutation } from '@/lib/tanstack/dataQuery';
import type { 
  AdminDeliveriesResponse, 
  AdminDeliveryDetail,
  AdminDeliveriesQueryParams,
  AssignDriverRequest,
  AssignDriverResponse,
  ReassignDriverRequest,
  ReassignDriverResponse,
  ApproveComplianceRequest,
  ApproveComplianceResponse,
  ForceCancelRequest,
  ForceCancelResponse,
  LegalHoldRequest,
  LegalHoldResponse,
  OpenDisputeRequest,
  OpenDisputeResponse,
  DriverLookupItem,
  DeliveryLookupItem,
  UserLookupItem,
} from '@/types/delivery';

const API_BASE_URL = import.meta.env.VITE_API_URL || '';

/**
 * Build query string from params
 */
function buildQueryString(params: AdminDeliveriesQueryParams): string {
  const searchParams = new URLSearchParams();
  
  if (params.status) searchParams.set('status', params.status);
  if (params.from) searchParams.set('from', params.from);
  if (params.to) searchParams.set('to', params.to);
  if (params.customerId) searchParams.set('customerId', params.customerId);
  if (params.customerType) searchParams.set('customerType', params.customerType);
  if (params.serviceType) searchParams.set('serviceType', params.serviceType);
  if (params.urgentOnly) searchParams.set('urgentOnly', 'true');
  if (params.disputedOnly) searchParams.set('disputedOnly', 'true');
  if (params.requiresOpsConfirmation) searchParams.set('requiresOpsConfirmation', 'true');
  if (params.withoutAssignment) searchParams.set('withoutAssignment', 'true');
  if (params.complianceMissing) searchParams.set('complianceMissing', 'true');
  if (params.activeWithoutTracking) searchParams.set('activeWithoutTracking', 'true');
  if (params.staleTracking) searchParams.set('staleTracking', 'true');
  if (params.page) searchParams.set('page', String(params.page));
  if (params.pageSize) searchParams.set('pageSize', String(params.pageSize));
  if (params.search) searchParams.set('search', params.search);
  
  const queryString = searchParams.toString();
  return queryString ? `?${queryString}` : '';
}

/**
 * Hook for fetching admin deliveries list
 */
export function useAdminDeliveries(params: AdminDeliveriesQueryParams = {}) {
  const queryString = buildQueryString(params);
  
  // Use a stable key by serializing params
  const paramsKey = JSON.stringify(params);
  
  return useDataQuery<AdminDeliveriesResponse>({
    apiEndPoint: `${API_BASE_URL}/api/deliveryRequests/admin${queryString}`,
    noFilter: true,
    staleTime: 30 * 1000, // 30 seconds
    queryKey: ['admin-deliveries', paramsKey],
  });
}

/**
 * Hook for fetching single delivery details
 */
export function useAdminDeliveryDetail(deliveryId: string | undefined) {
  return useDataQuery<AdminDeliveryDetail>({
    apiEndPoint: deliveryId 
      ? `${API_BASE_URL}/api/deliveryRequests/${deliveryId}/admin`
      : '',
    noFilter: true,
    enabled: !!deliveryId,
    staleTime: 60 * 1000, // 1 minute
    queryKey: ['admin-delivery-detail', deliveryId],
  });
}

/**
 * Hook for fetching global delivery status counts.
 *
 * These counts are NOT affected by filters or pagination — they always
 * reflect the total counts across ALL deliveries in the database.
 * Used by the admin deliveries page KPI cards so the counts stay stable
 * when the admin changes filters or pages.
 *
 * The response includes both COMPLETED (has dropoff evidence) and CLOSED
 * (COMPLETED but no dropoff evidence) as separate counts.
 */
export interface DeliveryStats {
  DRAFT: number;
  QUOTED: number;
  LISTED: number;
  BOOKED: number;
  ACTIVE: number;
  COMPLETED: number;
  CLOSED: number;
  CANCELLED: number;
  EXPIRED: number;
  DISPUTED: number;
  total: number;
  disputedCount: number;
}

export function useAdminDeliveryStats() {
  return useDataQuery<DeliveryStats>({
    apiEndPoint: `${API_BASE_URL}/api/deliveryRequests/admin/stats`,
    noFilter: true,
    staleTime: 60 * 1000, // 1 minute — counts stay stable for 1 min
    queryKey: ['admin-delivery-stats'],
  });
}

/**
 * Hook for fetching driver lookup list (minimal)
 */
export function useDriverLookup() {
  return useDataQuery<DriverLookupItem[]>({
    apiEndPoint: `${API_BASE_URL}/api/drivers/lookup/minimal`,
    noFilter: true,
    staleTime: 5 * 60 * 1000, // 5 minutes
  });
}

/**
 * Hook for fetching delivery lookup list (minimal)
 */
export function useDeliveryLookup(options?: {
  enabled?: boolean;
  staleTime?: number;
}) {
  const { enabled = true, staleTime = 5 * 60 * 1000 } = options || {}; // 5 minutes

  return useDataQuery<DeliveryLookupItem[]>({
    apiEndPoint: `${API_BASE_URL}/api/deliveryRequests/lookup/minimal`,
    enabled,
    noFilter: true,
    staleTime,
  });
}

/**
 * Hook for fetching user lookup list (minimal)
 */
export function useUserLookup(options?: {
  enabled?: boolean;
  staleTime?: number;
}) {
  const { enabled = true, staleTime = 5 * 60 * 1000 } = options || {}; // 5 minutes

  return useDataQuery<UserLookupItem[]>({
    apiEndPoint: `${API_BASE_URL}/api/users/lookup/minimal`,
    enabled,
    noFilter: true,
    staleTime,
  });
}

/**
 * Format date for display
 */
export function formatDeliveryDate(dateString: string | null | undefined, timeOnly = false): string {
  if (!dateString) return '—';
  const date = new Date(dateString);
  if (timeOnly) {
    return date.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Format relative time
 */
export function formatRelativeTime(dateString: string | null | undefined): string {
  if (!dateString) return '—';
  const date = new Date(dateString);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMins / 60);
  const diffDays = Math.floor(diffHours / 24);
  
  if (diffMins < 1) return 'Just now';
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays < 7) return `${diffDays}d ago`;
  return formatDeliveryDate(dateString);
}

/**
 * Get status color classes
 */
export function getStatusColor(status: string): {
  bg: string;
  text: string;
  border: string;
} {
  switch (status) {
    case 'ACTIVE':
      return {
        bg: 'bg-emerald-50 dark:bg-emerald-900/10',
        text: 'text-emerald-700 dark:text-emerald-300',
        border: 'border-emerald-200 dark:border-emerald-800',
      };
    case 'BOOKED':
      return {
        bg: 'bg-blue-50 dark:bg-blue-900/10',
        text: 'text-blue-700 dark:text-blue-300',
        border: 'border-blue-200 dark:border-blue-800',
      };
    case 'QUOTED':
      return {
        bg: 'bg-slate-50 dark:bg-slate-800/50',
        text: 'text-slate-700 dark:text-slate-300',
        border: 'border-slate-200 dark:border-slate-700',
      };
    case 'LISTED':
      return {
        bg: 'bg-indigo-50 dark:bg-indigo-900/10',
        text: 'text-indigo-700 dark:text-indigo-300',
        border: 'border-indigo-200 dark:border-indigo-800',
      };
    case 'COMPLETED':
      return {
        bg: 'bg-green-50 dark:bg-green-900/10',
        text: 'text-green-700 dark:text-green-300',
        border: 'border-green-200 dark:border-green-800',
      };
    case 'CANCELLED':
      return {
        bg: 'bg-slate-50 dark:bg-slate-900/50',
        text: 'text-slate-600 dark:text-slate-400',
        border: 'border-slate-300 dark:border-slate-700',
      };
    case 'CLOSED':
      // "Closed" = cancelled by admin/customer without drop-off evidence.
      // Uses a distinct orange/amber color to distinguish from regular "Cancelled".
      return {
        bg: 'bg-orange-50 dark:bg-orange-900/10',
        text: 'text-orange-700 dark:text-orange-300',
        border: 'border-orange-200 dark:border-orange-800',
      };
    case 'DISPUTED':
      return {
        bg: 'bg-rose-50 dark:bg-rose-900/10',
        text: 'text-rose-700 dark:text-rose-300',
        border: 'border-rose-200 dark:border-rose-800',
      };
    case 'EXPIRED':
      return {
        bg: 'bg-amber-50 dark:bg-amber-900/10',
        text: 'text-amber-700 dark:text-amber-300',
        border: 'border-amber-200 dark:border-amber-800',
      };
    default:
      return {
        bg: 'bg-slate-50 dark:bg-slate-800/50',
        text: 'text-slate-600 dark:text-slate-300',
        border: 'border-slate-200 dark:border-slate-700',
      };
  }
}

/**
 * Compute the display status for a delivery.
 *
 * CLOSED is now a real DB status (not a frontend-computed display status),
 * so this function just returns the raw status. Kept for backwards compat.
 */
export function getDisplayStatus(delivery: {
  status: string;
  closedByActorRole?: string | null;
}): string {
  return delivery.status;
}

/**
 * Human-readable label for a closed delivery — "Closed by Admin" or
 * "Closed by Customer". Returns null if not closed or actor unknown.
 */
export function getClosedByLabel(closedByActorRole?: string | null): string | null {
  if (closedByActorRole === 'ADMIN') return 'Closed by Admin';
  if (closedByActorRole === 'PRIVATE_CUSTOMER' || closedByActorRole === 'BUSINESS_CUSTOMER' || closedByActorRole === 'DEALER') {
    return 'Closed by Customer';
  }
  return null;
}

/**
 * Human-readable label for a cancelled delivery — "Cancelled by Admin" or
 * "Cancelled by Dealer". Returns null if not cancelled or actor unknown.
 */
export function getCancelledByLabel(cancelledByActorRole?: string | null): string | null {
  if (cancelledByActorRole === 'ADMIN') return 'Cancelled by Admin';
  if (cancelledByActorRole === 'PRIVATE_CUSTOMER' || cancelledByActorRole === 'BUSINESS_CUSTOMER' || cancelledByActorRole === 'DEALER') {
    return 'Cancelled by Dealer';
  }
  return null;
}

/**
 * Get service type display name
 */
export function getServiceTypeLabel(serviceType: string): string {
  switch (serviceType) {
    case 'HOME_DELIVERY':
      return 'Home Delivery';
    case 'BETWEEN_LOCATIONS':
      return 'Between Locations';
    case 'SERVICE_PICKUP_RETURN':
      return 'Service Pickup/Return';
    default:
      return serviceType;
  }
}

/**
 * Get tracking status label
 */
export function getTrackingStatusLabel(status: string): string {
  switch (status) {
    case 'NOT_STARTED':
      return 'Not Started';
    case 'STARTED':
      return 'In Progress';
    case 'STOPPED':
      return 'Completed';
    default:
      return status;
  }
}

/**
 * Format miles driven
 */
export function formatMiles(miles: number | null | undefined): string {
  if (miles === null || miles === undefined) return '—';
  return `${miles.toFixed(1)} mi`;
}

/**
 * Format currency
 */
export function formatCurrency(amount: number | null | undefined): string {
  if (amount === null || amount === undefined) return '—';
  return `$${amount.toFixed(2)}`;
}

// ==================== ACTION MUTATION HOOKS ====================

/**
 * Hook for assigning a driver to a delivery.
 *
 * Used for the INITIAL assignment only — when the delivery has no active
 * driver yet (status QUOTED or LISTED). If the delivery already has an
 * active assignment (status BOOKED), use `useReassignDriver` instead —
 * the `/assign-driver` endpoint rejects deliveries that aren't in QUOTED
 * or LISTED state.
 */
export function useAssignDriver(deliveryId: string) {
  return useDataMutation<AssignDriverResponse, AssignDriverRequest>({
    apiEndPoint: `${API_BASE_URL}/api/deliveryRequests/${deliveryId}/assign-driver`,
    method: 'POST',
    successMessage: 'Request posted to the marketplace',
    invalidateQueryKey: [
      ['admin-deliveries'],
      ['admin-delivery-detail', deliveryId],
    ],
  });
}

/**
 * Hook for REASSIGNING a delivery that already has an active driver.
 *
 * Calls the `/reassign` endpoint (PATCH), which:
 *   1. Unassigns the current driver (sets unassignedAt = now() on the
 *      existing DeliveryAssignment row — preserved for audit history).
 *   2. Creates a new DeliveryAssignment row for the new driver.
 *   3. Transitions the delivery status to BOOKED (if not already).
 *
 * Allowed delivery states: LISTED, BOOKED. The initial-assign endpoint
 * (`/assign-driver`) would reject these with a 400 "Delivery can only be
 * assigned from QUOTED or LISTED state" — this hook is the correct one
 * to use when `delivery.activeAssignment` is non-null.
 *
 * Note the field name difference: assign uses `driverId`, reassign uses
 * `newDriverId`. The backend DTOs enforce this.
 */
export function useReassignDriver(deliveryId: string) {
  return useDataMutation<AssignDriverResponse, ReassignDriverRequest>({
    apiEndPoint: `${API_BASE_URL}/api/deliveryRequests/${deliveryId}/reassign`,
    method: 'PATCH',
    successMessage: 'Request posted back to the marketplace',
    invalidateQueryKey: [
      ['admin-deliveries'],
      ['admin-delivery-detail', deliveryId],
    ],
  });
}

/**
 * Hook for approving compliance on a delivery
 */
export function useApproveCompliance(deliveryId: string) {
  return useDataMutation<ApproveComplianceResponse, ApproveComplianceRequest>({
    apiEndPoint: `${API_BASE_URL}/api/deliveryRequests/${deliveryId}/approve-compliance`,
    method: 'POST',
    successMessage: 'Compliance approved successfully',
    invalidateQueryKey: [
      ['admin-deliveries'],
      ['admin-delivery-detail', deliveryId],
    ],
  });
}

/**
 * Hook for force-cancelling a delivery
 */
export function useForceCancel(deliveryId: string) {
  return useDataMutation<ForceCancelResponse, ForceCancelRequest>({
    apiEndPoint: `${API_BASE_URL}/api/deliveryRequests/${deliveryId}/force-cancel`,
    method: 'POST',
    successMessage: 'Delivery cancelled successfully',
    invalidateQueryKey: [
      ['admin-deliveries'],
      ['admin-delivery-detail', deliveryId],
    ],
  });
}

/**
 * Close penalty preview — returned by GET /api/deliveryRequests/:id/close-penalty-preview.
 *
 * Shows whether a driver has committed to the delivery (status is BOOKED or
 * ACTIVE), the penalty amount, and a human-readable summary. Used by the
 * admin cancel dialog to let the admin decide whether to apply the
 * configured close penalty (amount comes from Delivery Policies settings).
 */
export interface ClosePenaltyPreview {
  driverCommitted: boolean;
  penaltyAmountDollars: number | null;
  penaltyAmountCents: number | null;
  driverId: string | null;
  outcome: 'apply_penalty' | 'no_penalty' | 'no_driver';
  summary: string;
}

/**
 * Hook for fetching the close penalty preview for a delivery.
 * Pass `enabled` = true only when the cancel dialog is open (avoids
 * fetching for every delivery in the list).
 */
export function useClosePenaltyPreview(deliveryId: string, enabled: boolean) {
  return useDataQuery<ClosePenaltyPreview>({
    apiEndPoint: deliveryId
      ? `${API_BASE_URL}/api/deliveryRequests/${deliveryId}/close-penalty-preview`
      : '',
    noFilter: true,
    enabled: !!deliveryId && enabled,
    staleTime: 0, // always refetch when the dialog opens
    queryKey: ['close-penalty-preview', deliveryId],
  });
}

/**
 * Hook for applying/removing legal hold on a delivery
 */
export function useLegalHold(deliveryId: string) {
  return useDataMutation<LegalHoldResponse, LegalHoldRequest>({
    apiEndPoint: `${API_BASE_URL}/api/deliveryRequests/${deliveryId}/legal-hold`,
    method: 'POST',
    successMessage: 'Legal hold updated successfully',
    invalidateQueryKey: [
      ['admin-deliveries'],
      ['admin-delivery-detail', deliveryId],
    ],
  });
}

/**
 * Hook for opening a dispute on a delivery
 */
export function useOpenDispute(deliveryId: string) {
  return useDataMutation<OpenDisputeResponse, OpenDisputeRequest>({
    apiEndPoint: `${API_BASE_URL}/api/deliveryRequests/${deliveryId}/open-dispute`,
    method: 'POST',
    successMessage: 'Dispute opened successfully',
    invalidateQueryKey: [
      ['admin-deliveries'],
      ['admin-delivery-detail', deliveryId],
    ],
  });
}

/**
 * Task 32: response for the admin "Send Tracking Link" action.
 * sentTo lists the addresses the fresh link was actually emailed to
 * (empty when the delivery has no email on file).
 */
export interface ResendTrackingLinkResponse {
  token: string;
  expiresAt: string;
  trackingUrl: string;
  sentTo: string[];
}

/**
 * Hook for sending a FRESH tracking link (admin delivery details page).
 *
 * Calls POST /tracking-link/resend which:
 *   1. Regenerates the share token — the previous link stops working
 *      immediately.
 *   2. Emails the new link to the customer and the recipient on file
 *      (driver is not emailed).
 *
 * Only valid while the delivery is LISTED, BOOKED, or ACTIVE — the
 * backend rejects it for finished deliveries.
 */
export function useResendTrackingLink(deliveryId: string) {
  return useDataMutation<ResendTrackingLinkResponse, void>({
    apiEndPoint: `${API_BASE_URL}/api/deliveryRequests/${deliveryId}/tracking-link/resend`,
    method: 'POST',
    invalidateQueryKey: [
      ['admin-delivery-detail', deliveryId],
    ],
  });
}

/**
 * Combined hook that provides all delivery action mutations
 */
export function useDeliveryActions(deliveryId: string, options?: {
  onSuccess?: (action: string) => void;
  onError?: (action: string, error: Error) => void;
}) {
  const assignDriver = useAssignDriver(deliveryId);
  const reassignDriver = useReassignDriver(deliveryId);
  const approveCompliance = useApproveCompliance(deliveryId);
  const forceCancel = useForceCancel(deliveryId);
  const legalHold = useLegalHold(deliveryId);
  const openDispute = useOpenDispute(deliveryId);
  const resendTrackingLink = useResendTrackingLink(deliveryId);

  return {
    assignDriver: {
      mutate: assignDriver.mutate,
      mutateAsync: assignDriver.mutateAsync,
      isPending: assignDriver.isPending,
      isError: assignDriver.isError,
      error: assignDriver.error,
      reset: assignDriver.reset,
    },
    reassignDriver: {
      mutate: reassignDriver.mutate,
      mutateAsync: reassignDriver.mutateAsync,
      isPending: reassignDriver.isPending,
      isError: reassignDriver.isError,
      error: reassignDriver.error,
      reset: reassignDriver.reset,
    },
    approveCompliance: {
      mutate: approveCompliance.mutate,
      mutateAsync: approveCompliance.mutateAsync,
      isPending: approveCompliance.isPending,
      isError: approveCompliance.isError,
      error: approveCompliance.error,
      reset: approveCompliance.reset,
    },
    forceCancel: {
      mutate: forceCancel.mutate,
      mutateAsync: forceCancel.mutateAsync,
      isPending: forceCancel.isPending,
      isError: forceCancel.isError,
      error: forceCancel.error,
      reset: forceCancel.reset,
    },
    legalHold: {
      mutate: legalHold.mutate,
      mutateAsync: legalHold.mutateAsync,
      isPending: legalHold.isPending,
      isError: legalHold.isError,
      error: legalHold.error,
      reset: legalHold.reset,
    },
    openDispute: {
      mutate: openDispute.mutate,
      mutateAsync: openDispute.mutateAsync,
      isPending: openDispute.isPending,
      isError: openDispute.isError,
      error: openDispute.error,
      reset: openDispute.reset,
    },
    resendTrackingLink: {
      mutate: resendTrackingLink.mutate,
      mutateAsync: resendTrackingLink.mutateAsync,
      isPending: resendTrackingLink.isPending,
      isError: resendTrackingLink.isError,
      error: resendTrackingLink.error,
      reset: resendTrackingLink.reset,
    },
    // Track if any action is in progress
    isAnyPending: 
      assignDriver.isPending || 
      reassignDriver.isPending || 
      approveCompliance.isPending || 
      forceCancel.isPending || 
      legalHold.isPending ||
      openDispute.isPending ||
      resendTrackingLink.isPending,
  };
}
