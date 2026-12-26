import { z } from 'zod';
import { CreateUserBodySchema, InviteUserBodySchema, PhoneE164Schema } from '@re-crm/shared';

const emptyTo = (replacement: undefined | null) => (v: unknown) =>
  typeof v === 'string' && v.trim() === '' ? replacement : v;

/** Same rules as the API (shared schemas); only the empty-phone input handling is UI specific. */
export const CreateFormSchema = CreateUserBodySchema.extend({
  phone: z.preprocess(emptyTo(undefined), PhoneE164Schema.optional()),
});
export const InviteFormSchema = InviteUserBodySchema.extend({
  phone: z.preprocess(emptyTo(undefined), PhoneE164Schema.optional()),
});
export const EditFormSchema = z.object({
  name: CreateUserBodySchema.shape.name,
  email: CreateUserBodySchema.shape.email,
  phone: z.preprocess(emptyTo(null), PhoneE164Schema.nullable()),
  roles: CreateUserBodySchema.shape.roles,
});

export interface UserFormValues {
  name: string;
  email: string;
  phone: string;
  roles: string[];
  password: string;
  sendInvite: boolean;
}
