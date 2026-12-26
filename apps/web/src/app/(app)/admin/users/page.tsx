'use client';

import { RequirePermission } from '../../../../auth/guards';
import { UsersPage } from '../../../../features/users/users-page';

export default function AdminUsersPage() {
  return (
    <RequirePermission permission="user:read">
      <UsersPage />
    </RequirePermission>
  );
}
