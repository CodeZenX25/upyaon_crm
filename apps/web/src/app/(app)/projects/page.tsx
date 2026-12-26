'use client';

import { RequirePermission } from '../../../auth/guards';
import { ProjectsPage } from '../../../features/inventory/projects-page';

export default function ProjectsRoute() {
  return (
    <RequirePermission permission="inventory:read">
      <ProjectsPage />
    </RequirePermission>
  );
}
