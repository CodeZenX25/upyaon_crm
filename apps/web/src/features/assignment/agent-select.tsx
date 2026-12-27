'use client';

import { useTranslations } from 'next-intl';
import { useAuth } from '../../auth/auth-provider';
import { Field } from '../../components/forms/field';
import { Select } from '../../components/ui/select';
import { useAsync } from '../../lib/use-async';

/** Active agents and sales managers the signed-in person may give leads to. */
export function AgentSelect({
  value,
  onChange,
  error,
  currentName,
  disabled,
}: {
  value: string;
  onChange: (id: string, name: string) => void;
  error?: string;
  /** Name of the stored agent, who may no longer be in the list. */
  currentName?: string | null;
  disabled?: boolean;
}) {
  const t = useTranslations('assignment.agent');
  const { api } = useAuth();
  const { data, error: failed } = useAsync(async (signal) => {
    const pages = await Promise.all(
      (['AGENT', 'SALES_MANAGER'] as const).map((role) =>
        api.listUsers({ page: 1, pageSize: 100, sort: 'name', status: 'active', role }, signal),
      ),
    );
    return [...new Map(pages.flatMap((p) => p.items).map((u) => [u.id, u])).values()];
  }, 'agents');
  const people = data ?? [];

  return (
    <Field
      label={t('label')}
      required
      error={failed ? t('loadError') : error}
      hint={data?.length === 0 ? t('none') : undefined}
    >
      {(c) => (
        <Select
          {...c}
          value={value}
          disabled={disabled}
          onChange={(e) =>
            onChange(e.target.value, people.find((p) => p.id === e.target.value)?.name ?? '')
          }
        >
          <option value="">{data || failed ? t('choose') : t('loading')}</option>
          {value && !people.some((p) => p.id === value) && (
            <option value={value}>{currentName ?? value}</option>
          )}
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.onLeaveUntil ? t('onLeave', { name: p.name }) : p.name}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}
