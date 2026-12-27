'use client';

import { useFormatter, useTranslations } from 'next-intl';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { Touch } from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { ErrorState, LoadingState } from '../../components/states';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { useAsync } from '../../lib/use-async';
import { useErrorMessage } from '../../lib/use-error-message';

const TOUCH_FIELDS = [
  'campaignName',
  'campaignId',
  'adsetName',
  'adsetId',
  'adName',
  'adId',
  'formName',
  'formId',
  'platform',
  'utmSource',
  'utmMedium',
  'utmCampaign',
  'landingPage',
] as const;

type Item = [string, ReactNode];

function Section({ title, items }: { title: string; items: Item[] }) {
  const id = `section-${title.replace(/\s+/g, '-')}`;
  return (
    <section aria-labelledby={id}>
      <Card>
        <CardHeader>
          <CardTitle>
            <span id={id}>{title}</span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-[14rem_1fr]">
            {items
              .filter(([, value]) => value !== null && value !== undefined && value !== '')
              .map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-muted-foreground break-words">{label}</dt>
                  <dd className="break-words whitespace-pre-wrap">{value}</dd>
                </div>
              ))}
          </dl>
        </CardContent>
      </Card>
    </section>
  );
}

export function LeadDetailPage({ leadId }: { leadId: string }) {
  const t = useTranslations('leads');
  const tSource = useTranslations('capture.sources');
  const tCommon = useTranslations('common');
  const format = useFormatter();
  const toMessage = useErrorMessage();
  const { api } = useAuth();
  const detail = useAsync((signal) => api.getLead(leadId, signal), leadId);
  const activities = useAsync((signal) => api.listLeadActivities(leadId, signal), leadId);

  if (detail.error) return <ErrorState message={toMessage(detail.error)} onRetry={detail.reload} />;
  if (!detail.data) return <LoadingState />;
  const { lead, attribution } = detail.data;

  const when = (iso: string) => (
    <time dateTime={iso}>
      {format.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' })}
    </time>
  );
  const touchItems = (touch: Touch): Item[] => [
    [t('touch.at'), when(touch.at)],
    [t('source'), tSource(touch.source)],
    ...TOUCH_FIELDS.map((f): Item => [t(`touch.${f}`), touch[f]]),
  ];
  const consent = [
    lead.consent.marketing ? t('consentMarketing') : null,
    lead.consent.whatsapp ? 'WhatsApp' : null,
  ].filter(Boolean);

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4">
      <div>
        <Link href="/leads" className="text-sm underline">
          {t('backToList')}
        </Link>
        <h1 className="text-2xl font-semibold break-words">{lead.name}</h1>
      </div>

      <Section
        title={t('details')}
        items={[
          [t('phone'), lead.phones.map((p) => p.e164).join(', ')],
          [t('email'), lead.emails.join(', ')],
          [t('stageLabel'), t(`stage.${lead.stage}`)],
          [t('source'), tSource(lead.source)],
          [t('sourceDetail'), lead.sourceDetail],
          [t('created'), when(lead.createdAt)],
          [t('tags'), lead.tags.join(', ')],
          [t('location'), lead.locationPreference],
          [t('budget'), lead.budgetMax === null ? null : format.number(lead.budgetMax)],
          [t('flatSize'), lead.flatSize],
          [t('consent'), consent.length > 0 ? consent.join(', ') : t('noConsent')],
          [t('consentSource'), lead.consent.source],
          [t('metaLeadId'), lead.metaLeadId],
        ]}
      />

      {attribution?.firstTouch && (
        <Section title={t('firstTouch')} items={touchItems(attribution.firstTouch)} />
      )}
      {attribution?.lastTouch && attribution.touchpoints.length > 1 && (
        <Section title={t('lastTouch')} items={touchItems(attribution.lastTouch)} />
      )}
      {Object.keys(lead.customFields).length > 0 && (
        <Section title={t('extra')} items={Object.entries(lead.customFields)} />
      )}

      <section aria-labelledby="lead-activity-heading" className="flex flex-col gap-2">
        <h2 id="lead-activity-heading" className="text-lg font-semibold">
          {t('activity')}
        </h2>
        {activities.error ? (
          <ErrorState message={toMessage(activities.error)} onRetry={activities.reload} />
        ) : !activities.data ? (
          <LoadingState />
        ) : activities.data.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{tCommon('none')}</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {activities.data.items.map((a) => (
              <li key={a.id} className="p-3 text-sm">
                <p className="text-xs text-muted-foreground">{when(a.occurredAt)}</p>
                <p className="break-words whitespace-pre-wrap">{a.summary}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
