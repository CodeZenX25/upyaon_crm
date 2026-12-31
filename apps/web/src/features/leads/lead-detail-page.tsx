'use client';

import { useFormatter, useTranslations } from 'next-intl';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { cleanMetaText, type LeadAnswerField, type Touch } from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { ErrorState, LoadingState } from '../../components/states';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { useCrmDates } from '../../lib/crm-dates';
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
              .map(([label, value], i) => (
                <div key={`${i}-${label}`} className="contents">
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
  const dates = useCrmDates();
  const toMessage = useErrorMessage();
  const { api } = useAuth();
  const detail = useAsync((signal) => api.getLead(leadId, signal), leadId);
  const activities = useAsync((signal) => api.listLeadActivities(leadId, signal), leadId);

  if (detail.error) return <ErrorState message={toMessage(detail.error)} onRetry={detail.reload} />;
  if (!detail.data) return <LoadingState />;
  const { lead, attribution } = detail.data;

  const when = (iso: string) => <time dateTime={iso}>{dates.dateTime(iso)}</time>;
  /** A lead field, with what the person wrote on the form when that says it differently. */
  const withAnswer = (value: string | number | null, ...fields: LeadAnswerField[]): ReactNode => {
    const said = lead.extraAnswers
      .filter((a) => a.field && fields.includes(a.field) && a.value !== String(value))
      .map((a) => a.value);
    if (said.length === 0) return value;
    return (
      <>
        {value !== null && <span>{value} </span>}
        <span className="text-muted-foreground">
          {t('formAnswer', { answer: said.join(', ') })}
        </span>
      </>
    );
  };
  const money = (n: number) => format.number(n);
  const budget =
    lead.budgetMin !== null && lead.budgetMax !== null
      ? `${money(lead.budgetMin)} – ${money(lead.budgetMax)}`
      : lead.budgetMax !== null
        ? t('budgetUpTo', { amount: money(lead.budgetMax) })
        : lead.budgetMin !== null
          ? t('budgetFrom', { amount: money(lead.budgetMin) })
          : null;
  // Leads from before the clean-up still hold Meta's raw keys here.
  const tidy = (text: string) => (lead.metaLeadId ? cleanMetaText(text) : text);
  const extra: Item[] = [
    ...lead.extraAnswers.filter((a) => !a.field).map((a): Item => [a.label, a.value]),
    ...Object.entries(lead.customFields).map(([k, v]): Item => [tidy(k), tidy(v)]),
  ];
  const touchItems = (touch: Touch): Item[] => [
    [t('touch.at'), when(touch.at)],
    [t('source'), tSource(touch.source)],
    ...TOUCH_FIELDS.map((f): Item => [t(`touch.${f}`), touch[f]]),
  ];
  const consent = [
    lead.consent.marketing ? t('consentMarketing') : null,
    lead.consent.whatsapp ? 'WhatsApp' : null,
  ].filter(Boolean);
  const consentSource =
    lead.consent.source === 'meta_lead_form' ? t('consentFromMetaForm') : lead.consent.source;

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
          [t('timeline'), withAnswer(lead.timeline && t(`timelines.${lead.timeline}`), 'timeline')],
          [t('location'), withAnswer(lead.locationPreference, 'locationPreference')],
          [t('budget'), withAnswer(budget, 'budgetMin', 'budgetMax')],
          [t('flatSize'), withAnswer(lead.flatSize, 'flatSize')],
          [t('consent'), consent.length > 0 ? consent.join(', ') : t('noConsent')],
          [t('consentSource'), consentSource],
          [t('consentForm'), lead.consent.formId],
          [t('consentAt'), lead.consent.timestamp && when(lead.consent.timestamp)],
          [t('metaLeadId'), lead.metaLeadId],
        ]}
      />

      {attribution?.firstTouch && (
        <Section title={t('firstTouch')} items={touchItems(attribution.firstTouch)} />
      )}
      {attribution?.lastTouch && attribution.touchpoints.length > 1 && (
        <Section title={t('lastTouch')} items={touchItems(attribution.lastTouch)} />
      )}
      {extra.length > 0 && <Section title={t('extra')} items={extra} />}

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
