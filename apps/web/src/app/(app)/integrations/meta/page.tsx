'use client';

import { RequirePermission } from '../../../../auth/guards';
import { MetaHealthPage } from '../../../../features/meta/health-page';

export default function MetaHealthPageRoute() {
  return (
    <RequirePermission permission="campaign:read">
      <MetaHealthPage />
    </RequirePermission>
  );
}
