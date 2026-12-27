'use client';

import { RequirePermission } from '../../../auth/guards';
import { AssignmentPage } from '../../../features/assignment/assignment-page';

export default function AssignmentPageRoute() {
  return (
    <RequirePermission permission="lead:assign">
      <AssignmentPage />
    </RequirePermission>
  );
}
