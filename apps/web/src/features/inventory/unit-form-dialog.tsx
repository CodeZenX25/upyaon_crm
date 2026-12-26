'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useForm, type Resolver } from 'react-hook-form';
import { toast } from 'sonner';
import {
  UNIT_FACINGS,
  UNIT_TYPES,
  type Block,
  type Unit,
  type UpdateUnitBody,
} from '@re-crm/shared';
import { useAuth } from '../../auth/auth-provider';
import { Field } from '../../components/forms/field';
import { zodResolver } from '../../components/forms/zod-resolver';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { Select } from '../../components/ui/select';
import { useErrorMessage } from '../../lib/use-error-message';
import { UnitFormSchema, toUnitBody, type UnitFormValues } from './schemas';

/** Create (when `unit` is null) or edit a unit. Re-mounted per open via `key`. */
export function UnitFormDialog({
  open,
  onOpenChange,
  projectId,
  blocks,
  unit,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  blocks: Block[];
  unit: Unit | null;
  onSaved: (unit: Unit) => void;
}) {
  const t = useTranslations('inventory');
  const tCommon = useTranslations('common');
  const tv = useTranslations('validation');
  const toMessage = useErrorMessage();
  const { api } = useAuth();
  const editing = unit !== null;
  const [serverError, setServerError] = useState<string | null>(null);

  const resolver: Resolver<UnitFormValues> = zodResolver<UnitFormValues>(UnitFormSchema, tv);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<UnitFormValues>({
    resolver,
    defaultValues: {
      unitNo: unit?.unitNo ?? '',
      blockId: unit?.blockId ?? '',
      unitType: unit?.unitType ?? 'APARTMENT',
      floor: unit ? String(unit.floor) : '',
      sizeSqft: unit ? String(unit.sizeSqft) : '',
      bedrooms: unit ? String(unit.bedrooms) : '',
      facing: unit?.facing ?? '',
      price: unit ? String(unit.price) : '',
    },
  });

  async function onSubmit(values: UnitFormValues) {
    setServerError(null);
    try {
      const body = toUnitBody(values);
      let saved: Unit;
      if (unit) {
        const patch: UpdateUnitBody = {};
        if (body.unitNo !== unit.unitNo) patch.unitNo = body.unitNo;
        if ((body.blockId ?? null) !== unit.blockId) patch.blockId = body.blockId ?? null;
        if (body.unitType !== unit.unitType) patch.unitType = body.unitType;
        if (body.floor !== unit.floor) patch.floor = body.floor;
        if (body.sizeSqft !== unit.sizeSqft) patch.sizeSqft = body.sizeSqft;
        if (body.bedrooms !== unit.bedrooms) patch.bedrooms = body.bedrooms;
        if ((body.facing ?? null) !== unit.facing) patch.facing = body.facing ?? null;
        if (body.price !== unit.price) patch.price = body.price;
        saved = Object.keys(patch).length > 0 ? await api.updateUnit(unit.id, patch) : unit;
      } else {
        saved = await api.createUnit(projectId, body);
      }
      toast.success(editing ? t('toast.unitUpdated') : t('toast.unitCreated'));
      onSaved(saved);
      onOpenChange(false);
    } catch (err) {
      setServerError(toMessage(err));
    }
  }

  const optional = tCommon('optional');
  return (
    <Dialog open={open} onOpenChange={(next) => !isSubmitting && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{editing ? t('unitForm.editTitle') : t('unitForm.createTitle')}</DialogTitle>
          <DialogDescription className="sr-only">{t('unitForm.description')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
          {serverError && <Alert tone="error">{serverError}</Alert>}
          <Field label={t('fields.unitNo')} error={errors.unitNo?.message} required>
            {(c) => <Input {...c} autoComplete="off" {...register('unitNo')} />}
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field
              label={t('fields.block')}
              optionalLabel={optional}
              error={errors.blockId?.message}
            >
              {(c) => (
                <Select {...c} {...register('blockId')}>
                  <option value="">{t('fields.noBlock')}</option>
                  {blocks.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('fields.unitType')} error={errors.unitType?.message} required>
              {(c) => (
                <Select {...c} {...register('unitType')}>
                  {UNIT_TYPES.map((v) => (
                    <option key={v} value={v}>
                      {t(`unitType.${v}`)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label={t('fields.floor')} error={errors.floor?.message} required>
              {(c) => (
                <Input {...c} inputMode="numeric" autoComplete="off" {...register('floor')} />
              )}
            </Field>
            <Field label={t('fields.sizeSqft')} error={errors.sizeSqft?.message} required>
              {(c) => (
                <Input {...c} inputMode="decimal" autoComplete="off" {...register('sizeSqft')} />
              )}
            </Field>
            <Field label={t('fields.bedrooms')} error={errors.bedrooms?.message} required>
              {(c) => (
                <Input {...c} inputMode="numeric" autoComplete="off" {...register('bedrooms')} />
              )}
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field
              label={t('fields.facing')}
              optionalLabel={optional}
              error={errors.facing?.message}
            >
              {(c) => (
                <Select {...c} {...register('facing')}>
                  <option value="">{t('fields.noFacing')}</option>
                  {UNIT_FACINGS.map((v) => (
                    <option key={v} value={v}>
                      {t(`facing.${v}`)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field
              label={t('fields.price')}
              hint={t('unitForm.priceHint')}
              error={errors.price?.message}
              required
            >
              {(c) => (
                <Input {...c} inputMode="numeric" autoComplete="off" {...register('price')} />
              )}
            </Field>
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={isSubmitting} onClick={() => onOpenChange(false)}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting
                ? tCommon('saving')
                : editing
                  ? tCommon('save')
                  : t('unitForm.createSubmit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
