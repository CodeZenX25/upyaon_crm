'use client';

import { RequirePermission } from '../../../auth/guards';
import { LeadsPage } from '../../../features/leads/leads-page';

export default function LeadsRoute() {
  return (
    <RequirePermission permission="lead:read">
      <LeadsPage />
    </RequirePermission>
  );
}
