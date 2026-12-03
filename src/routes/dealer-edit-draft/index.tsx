import { lazy, Suspense } from 'react'
import RoutePending from '@/components/shared/RoutePending'
const EditDraftPage = lazy(() => import('@/components/pages/dealer-edit-draft'))
import { createFileRoute } from "@tanstack/react-router";
import { DealerRouteGuard } from '@/components/auth/DealerRouteGuard'

export const Route = createFileRoute("/dealer-edit-draft/")({
  component: RouteComponent,
});

function RouteComponent() {
  return (
    <DealerRouteGuard>
      <Suspense fallback={<RoutePending />}>
        <EditDraftPage />
      </Suspense>
    </DealerRouteGuard>
  );
}
