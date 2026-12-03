import { lazy, Suspense } from 'react'
import RoutePending from '@/components/shared/RoutePending'
const DealerDrafts = lazy(() => import('@/components/pages/dealer-drafts'))
import { createFileRoute } from "@tanstack/react-router";
import { DealerRouteGuard } from '@/components/auth/DealerRouteGuard'

export const Route = createFileRoute("/dealer-drafts/")({
  component: RouteComponent,
});

function RouteComponent() {
  return (
    <DealerRouteGuard>
      <Suspense fallback={<RoutePending />}>
        <DealerDrafts />
      </Suspense>
    </DealerRouteGuard>
  );
}
