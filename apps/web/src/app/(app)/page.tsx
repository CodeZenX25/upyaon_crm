'use client';

import { useTranslations } from 'next-intl';
import { useAuth } from '../../auth/auth-provider';
import { HealthCard } from '../../components/health-card';
import { AgentSources } from '../../features/assignment/agent-sources';
import { MetaTokenAlert } from '../../features/meta/token-alert';
import { Badge } from '../../components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';

export default function DashboardPage() {
  const t = useTranslations('dashboard');
  const tRoles = useTranslations('roles');
  const { user, scope } = useAuth();
  if (!user || !scope) return null;
  const scopeLabel = { all: t('scopeAll'), team: t('scopeTeam'), own: t('scopeOwn') }[scope];

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-muted-foreground">{t('welcome', { name: user.name })}</p>
      </div>
      <MetaTokenAlert />
      <div className="grid gap-4 sm:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('roles')}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {user.roles.map((r) => (
              <Badge key={r} tone="info">
                {tRoles(r)}
              </Badge>
            ))}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('scope')}</CardTitle>
          </CardHeader>
          <CardContent>
            <p>{scopeLabel}</p>
          </CardContent>
        </Card>
      </div>
      <AgentSources />
      <HealthCard />
    </div>
  );
}
