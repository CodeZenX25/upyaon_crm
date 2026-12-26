'use client';

import { useParams } from 'next/navigation';
import { RequirePermission } from '../../../../auth/guards';
import { ProjectDetailPage } from '../../../../features/inventory/project-detail-page';

export default function ProjectDetailRoute() {
  const { id } = useParams<{ id: string }>();
  return (
    <RequirePermission permission="inventory:read">
      <ProjectDetailPage projectId={id} />
    </RequirePermission>
  );
}
