import { z } from 'zod';
import { RoleSchema } from './enums';
import { PERMISSIONS, RECORD_SCOPES } from './permissions';

// ---- constants shared by API and clients ------------------------------------------------------
export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const LOGIN_MAX_FAILED_ATTEMPTS = 5;
export const LOGIN_LOCKOUT_MINUTES = 15;
export const RESET_TOKEN_TTL_MINUTES = 30;
export const INVITE_TOKEN_TTL_HOURS = 72;
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128; // argon2 is fine with long input; cap to bound CPU

export const USER_STATUSES = ['active', 'invited', 'inactive'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const AUDIT_ACTIONS = [
  'auth.login',
  'auth.login_failed',
  'auth.logout',
  'auth.logout_all',
  'auth.refresh_reuse_detected',
  'auth.password_changed',
  'auth.password_reset_requested',
  'auth.password_reset',
  'user.created',
  'user.invited',
  'user.updated',
  'user.deactivated',
  'user.reactivated',
  'user.roles_changed',
  'user.team_changed',
  'user.leave_changed',
  'project.created',
  'project.updated',
  'project.deleted',
  'block.created',
  'block.updated',
  'block.deleted',
  'unit.created',
  'unit.updated',
  'unit.deleted',
  'unit.held',
  'unit.released',
  'unit.hold_expired',
  'unit.status_changed',
  'unit.imported',
  'lead.created',
  'lead.duplicate_merged',
  'lead.updated',
  'lead.deleted',
  'lead.assigned',
  'lead.auto_assigned',
  'lead.stage_changed',
  'lead.merged',
  'leadform.created',
  'leadform.updated',
  'leadform.deleted',
  'lead.imported',
  'lead.meta_backfilled',
  'meta.connected',
  'meta.disconnected',
  'meta.form_updated',
  'meta.jobs_retried',
  'meta.reconcile_requested',
  'meta.token_alert',
  'pipeline.updated',
  'assignment_rules.updated',
  'assignment_rule.created',
  'assignment_rule.updated',
  'assignment_rule.deleted',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

// ---- field schemas ----------------------------------------------------------------------------
export const EmailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());

/** E.164: "+" then 8-15 digits, no leading zero (e.g. +8801712345678). */
export const PhoneE164Schema = z
  .string()
  .trim()
  .regex(/^\+[1-9]\d{7,14}$/, 'must be in E.164 format, e.g. +8801712345678');

const COMMON_PASSWORDS = new Set([
  'password1234',
  '123456789012',
  'qwertyuiop12',
  'letmein12345',
  'changeme1234',
  'password12345',
  'administrator',
]);

/** Length over composition (NIST 800-63B): 12-128 chars, not a trivially common password. */
export const PasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(PASSWORD_MAX_LENGTH)
  .refine((v) => !COMMON_PASSWORDS.has(v.toLowerCase()), 'is too common')
  .refine((v) => v.trim().length > 0, 'must not be blank');

const ObjectIdString = z.string().regex(/^[a-f0-9]{24}$/i, 'must be a valid id');
export const ObjectIdSchema = ObjectIdString;
const NameSchema = z.string().trim().min(1).max(100);
const RolesSchema = z.array(RoleSchema).min(1).max(RoleSchema.options.length);
const unique = <T extends string>(arr: T[]): boolean => new Set(arr).size === arr.length;

// ---- auth request bodies ----------------------------------------------------------------------
export const LoginBodySchema = z.object({
  email: EmailSchema,
  // Do not apply the password policy on login: only check it is a sane string.
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});
export type LoginBody = z.infer<typeof LoginBodySchema>;

export const ChangePasswordBodySchema = z.object({
  currentPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  newPassword: PasswordSchema,
});
export type ChangePasswordBody = z.infer<typeof ChangePasswordBodySchema>;

export const ForgotPasswordBodySchema = z.object({ email: EmailSchema });
export type ForgotPasswordBody = z.infer<typeof ForgotPasswordBodySchema>;

export const ResetPasswordBodySchema = z.object({
  token: z.string().min(20).max(200),
  newPassword: PasswordSchema,
});
export type ResetPasswordBody = z.infer<typeof ResetPasswordBodySchema>;

// ---- user admin request bodies ----------------------------------------------------------------
export const CreateUserBodySchema = z.object({
  name: NameSchema,
  email: EmailSchema,
  phone: PhoneE164Schema.optional(),
  roles: RolesSchema.refine(unique, 'roles must be unique'),
  teamId: ObjectIdString.nullable().optional(),
  password: PasswordSchema,
});
export type CreateUserBody = z.infer<typeof CreateUserBodySchema>;

export const InviteUserBodySchema = CreateUserBodySchema.omit({ password: true });
export type InviteUserBody = z.infer<typeof InviteUserBodySchema>;

export const UpdateUserBodySchema = z
  .object({
    name: NameSchema.optional(),
    email: EmailSchema.optional(),
    phone: PhoneE164Schema.nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'at least one field is required');
export type UpdateUserBody = z.infer<typeof UpdateUserBodySchema>;

export const AssignRolesBodySchema = z.object({
  roles: RolesSchema.refine(unique, 'roles must be unique'),
});
export type AssignRolesBody = z.infer<typeof AssignRolesBodySchema>;

export const AssignTeamBodySchema = z.object({ teamId: ObjectIdString.nullable() });
export type AssignTeamBody = z.infer<typeof AssignTeamBodySchema>;

/** On leave until this moment: no automatic leads. null = back at work. */
export const SetLeaveBodySchema = z.object({
  until: z.iso.datetime({ offset: true }).nullable(),
});
export type SetLeaveBody = z.infer<typeof SetLeaveBodySchema>;

export const IdParamsSchema = z.object({ id: ObjectIdString });

// ---- responses --------------------------------------------------------------------------------
export interface PublicUser {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  roles: z.infer<typeof RoleSchema>[];
  status: UserStatus;
  teamId: string | null;
  /** Set only while the person is on leave. */
  onLeaveUntil?: string | null;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface AuthSession {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  user: PublicUser;
}

// ---- response schemas (clients validate what the API returns) --------------------------------
export const PublicUserSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  phone: z.string().nullable(),
  roles: z.array(RoleSchema),
  status: z.enum(USER_STATUSES),
  teamId: z.string().nullable(),
  onLeaveUntil: z.string().nullable().optional(),
  lastLoginAt: z.string().nullable(),
  createdAt: z.string(),
}) satisfies z.ZodType<PublicUser>;

export const AuthSessionSchema = z.object({
  accessToken: z.string().min(1),
  tokenType: z.literal('Bearer'),
  expiresIn: z.number().int().positive(),
  user: PublicUserSchema,
}) satisfies z.ZodType<AuthSession>;

/** GET /api/auth/me */
export const MeResponseSchema = z.object({
  user: PublicUserSchema,
  permissions: z.array(z.enum(PERMISSIONS)),
  scope: z.enum(RECORD_SCOPES),
});
export type MeResponse = z.infer<typeof MeResponseSchema>;
