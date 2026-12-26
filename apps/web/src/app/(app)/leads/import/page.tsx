'use client';

import { RequirePermission } from '../../../../auth/guards';
import { ImportLeadsPage } from '../../../../features/capture/import-leads-page';

export default function ImportLeadsRoute() {
  return (
    <RequirePermission permission="lead:import">
      <ImportLeadsPage />
    </RequirePermission>
  );
}
