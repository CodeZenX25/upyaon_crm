'use client';

import { RequirePermission } from '../../../../../auth/guards';
import { MetaFormsPage } from '../../../../../features/meta/forms-page';

export default function MetaFormsPageRoute() {
  return (
    <RequirePermission permission="campaign:read">
      <MetaFormsPage />
    </RequirePermission>
  );
}
