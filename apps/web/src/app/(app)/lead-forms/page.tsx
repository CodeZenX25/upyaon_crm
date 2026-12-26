'use client';

import { RequirePermission } from '../../../auth/guards';
import { LeadFormsPage } from '../../../features/capture/lead-forms-page';

export default function LeadFormsRoute() {
  return (
    <RequirePermission permission="campaign:read">
      <LeadFormsPage />
    </RequirePermission>
  );
}
