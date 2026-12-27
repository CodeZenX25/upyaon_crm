'use client';

import { useParams } from 'next/navigation';
import { RequirePermission } from '../../../../auth/guards';
import { LeadDetailPage } from '../../../../features/leads/lead-detail-page';

export default function LeadDetailRoute() {
  const { id } = useParams<{ id: string }>();
  return (
    <RequirePermission permission="lead:read">
      <LeadDetailPage leadId={id} />
    </RequirePermission>
  );
}
