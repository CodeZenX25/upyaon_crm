'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { useController, type Control, type UseFormRegister } from 'react-hook-form';
import type { PublicUser } from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { Field } from '../../components/forms/field';
import { Alert } from '../../components/ui/alert';
import { Select } from '../../components/ui/select';
import type { LeadFormValues } from './lead-form-values';

const ASSIGNABLE = ['AGENT', 'SALES_MANAGER'] as const;

/**
 * The form's own assignment rule. Needs the user list, so only people with user:read can change it;
 * for everyone else the stored rule is kept as it is.
 */
export function AssignmentFields({
  register,
  control,
  strategy,
  error,
}: {
  register: UseFormRegister<LeadFormValues>;
  control: Control<LeadFormValues>;
  strategy: LeadFormValues['assignStrategy'];
  error: string | undefined;
}) {
  const t = useTranslations('capture.assignment');
  const { api, can } = useAuth();
  const allowed = can('user:read');
  const [people, setPeople] = useState<PublicUser[] | null>(null);
  const [failed, setFailed] = useState(false);
  const { field } = useController({ control, name: 'agentIds' });

  useEffect(() => {
    if (!allowed) return;
    const controller = new AbortController();
    Promise.all(
      ASSIGNABLE.map((role) =>
        api.listUsers(
          { page: 1, pageSize: 100, sort: 'name', status: 'active', role },
          controller.signal,
        ),
      ),
    )
      .then((pages) => {
        if (controller.signal.aborted) return;
        const byId = new Map(pages.flatMap((p) => p.items).map((u) => [u.id, u]));
        setPeople([...byId.values()]);
      })
      .catch(() => !controller.signal.aborted && setFailed(true));
    return () => controller.abort();
  }, [allowed, api]);

  if (!allowed) return <p className="text-xs text-muted-foreground">{t('adminOnly')}</p>;

  return (
    <fieldset className="flex flex-col gap-3 rounded-md border p-3">
      <legend className="px-1 text-sm font-medium">{t('legend')}</legend>
      <Field label={t('strategy')}>
        {(c) => (
          <Select {...c} {...register('assignStrategy')}>
            <option value="">{t('inherit')}</option>
            <option value="round_robin">{t('roundRobin')}</option>
            <option value="by_load">{t('byLoad')}</option>
          </Select>
        )}
      </Field>
      {strategy !== '' && (
        <div role="group" aria-label={t('agents')} className="flex flex-col gap-2">
          <p className="text-sm font-medium">{t('agents')}</p>
          {failed && <Alert tone="error">{t('loadError')}</Alert>}
          {!failed && people === null && (
            <p role="status" className="text-sm text-muted-foreground">
              {t('loading')}
            </p>
          )}
          {people?.length === 0 && <p className="text-sm text-muted-foreground">{t('none')}</p>}
          {people &&
            [
              ...people,
              // Saved on the form but no longer active: show them so they can be unticked.
              ...field.value
                .filter((id) => !people.some((p) => p.id === id))
                .map((id) => ({ id, name: t('inactive') })),
            ].map((p) => (
              <label key={p.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-[var(--primary)]"
                  checked={field.value.includes(p.id)}
                  onChange={(e) =>
                    field.onChange(
                      e.target.checked
                        ? [...field.value, p.id]
                        : field.value.filter((id) => id !== p.id),
                    )
                  }
                />
                {p.name}
              </label>
            ))}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {t('pickOne')}
            </p>
          )}
        </div>
      )}
    </fieldset>
  );
}
