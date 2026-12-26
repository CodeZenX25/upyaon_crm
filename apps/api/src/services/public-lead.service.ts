import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
import {
  CreateLeadBodySchema,
  ERROR_CODES,
  HONEYPOT_FIELD,
  parsePublicSubmission,
  readConsent,
  readHoneypot,
  readSubmissionId,
  sanitizeTouch,
} from '@re-crm/shared';
import type { CreateLeadBody, FormField } from '@re-crm/shared';
import { getConfig } from '../config';
import { getCaptchaVerifier } from '../lib/captcha';
import {
  BadRequestError,
  ConflictError,
  ServiceUnavailableError,
  ValidationError,
} from '../lib/errors';
import { logger } from '../lib/logger';
import { LeadFormModel } from '../models/lead-form.model';
import type { LeadFormDoc } from '../models/lead-form.model';
import { LeadFormSubmissionModel } from '../models/lead-form-submission.model';
import { pickAssignee } from './assignment.service';
import type { RequestMeta } from './audit.service';
import { createLeadCore } from './lead.service';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const isDuplicateKey = (e: unknown): boolean => (e as { code?: unknown })?.code === 11000;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export interface PublicSubmitOutcome {
  /** What the visitor is told. Identical for a new lead, a known lead, a replay and a bot. */
  message: string;
  redirect: string | null;
}

/** Fields of the request we need, as plain data (the route reads them from JSON or a form post). */
export interface PublicSubmitInput {
  raw: Record<string, unknown>;
  /** The Idempotency-Key header, used when the body has no submissionId. */
  headerKey: string | null;
  ip: string;
}

const AUTO_ID_WINDOW_MS = 10 * 60_000;
const LOCK_MS = 30_000;
const WAIT_MS = 3_000;

/**
 * Handle one public submission after the route has checked the form, origin and rate limit.
 *
 * Order: honeypot (silent success) -> captcha -> consent -> field validation -> idempotency claim ->
 * create/merge through the Step 6 dedupe. The answer never says whether the lead was new.
 */
export async function submitPublicLead(
  form: LeadFormDoc & { _id: Types.ObjectId },
  input: PublicSubmitInput,
  meta: RequestMeta,
): Promise<PublicSubmitOutcome> {
  const outcome: PublicSubmitOutcome = {
    message: form.thankYouMessage,
    redirect: form.thankYouUrl ?? null,
  };
  const { raw } = input;

  // 1. Bots fill every input, including the one people cannot see. Say "thanks", store nothing.
  if (readHoneypot(raw)) {
    logger.info({ formKey: form.formKey, field: HONEYPOT_FIELD }, 'honeypot filled, ignored');
    return outcome;
  }

  // 2. Captcha (fails closed when required and no verifier is registered).
  if (form.captchaRequired) {
    const verifier = getCaptchaVerifier();
    if (!verifier)
      throw new ServiceUnavailableError('Captcha is not available', {
        code: ERROR_CODES.CAPTCHA_UNAVAILABLE,
      });
    const token = typeof raw.captchaToken === 'string' ? raw.captchaToken.slice(0, 4096) : null;
    let human: boolean;
    try {
      human = await verifier.verify(token, { ip: input.ip, formKey: form.formKey });
    } catch (err) {
      logger.error({ formKey: form.formKey, err: String(err) }, 'captcha verifier failed');
      throw new ServiceUnavailableError('Captcha is not available', {
        code: ERROR_CODES.CAPTCHA_UNAVAILABLE,
      });
    }
    if (!human)
      throw new BadRequestError('Captcha check failed', { code: ERROR_CODES.CAPTCHA_FAILED });
  }

  // 3. Consent is required, always. No consent, no lead.
  if (!readConsent(raw))
    throw new ValidationError('Consent is required', {
      code: ERROR_CODES.CONSENT_REQUIRED,
      details: [{ path: 'consent', code: 'required' }],
    });

  // 4. The form's own fields.
  const parsed = parsePublicSubmission(form.fields as FormField[], raw);
  if (!parsed.ok)
    throw new ValidationError('Please check the form', {
      details: parsed.issues.map((i) => ({ path: i.field, code: i.code })),
    });
  const data = parsed.data;

  // 5. Idempotency: the same submission id (or, without one, the same person + form within a few
  // minutes) is processed once.
  const given = readSubmissionId(raw) ?? readHeaderKey(input.headerKey);
  const submissionId =
    given ?? `auto_${sha256(`${form.formKey}|${data.phone.e164}|${data.name}`).slice(0, 32)}`;
  const ttlMs = given ? getConfig().PUBLIC_FORM_REPLAY_TTL_HOURS * 3_600_000 : AUTO_ID_WINDOW_MS;
  const phoneHash = sha256(data.phone.e164);
  const claim = await claimSubmission(form.formKey, submissionId, phoneHash, ttlMs);
  if (claim === 'replay') return outcome;

  try {
    const touch = {
      ...sanitizeTouch(raw),
      formId: form.formKey,
      formName: form.name.slice(0, 200),
    };
    const lead: CreateLeadBody = CreateLeadBodySchema.parse({
      name: data.name,
      phones: [data.phone.e164],
      emails: data.email ? [data.email] : [],
      source: 'website',
      sourceDetail: form.name.slice(0, 200),
      projectInterestIds: form.projectId ? [String(form.projectId)] : [],
      budgetMax: data.budgetMax,
      locationPreference: data.locationPreference,
      flatSize: data.flatSize,
      purpose: data.purpose,
      timeline: data.timeline,
      consent: {
        marketing: true,
        whatsapp: form.consentWhatsapp,
        source: `form:${form.formKey}`,
      },
      attribution: touch,
    });
    const formRule = form.assignment
      ? {
          formKey: form.formKey,
          strategy: form.assignment.strategy,
          agentIds: form.assignment.agentIds.map(String),
        }
      : undefined;
    await createLeadCore({ actorId: null, viewer: null }, lead, meta, {
      note: data.message ? `Message from the form: ${data.message}` : null,
      resolveOwner: async () => {
        const picked = await pickAssignee({
          source: 'website',
          projectInterestIds: lead.projectInterestIds ?? [],
          ...(formRule ? { formRule } : {}),
        });
        return picked ? { ownerId: picked.ownerId, teamId: picked.teamId, via: picked.via } : null;
      },
    });
  } catch (err) {
    // Let the visitor retry with the same id.
    await LeadFormSubmissionModel.deleteOne({ formKey: form.formKey, submissionId }).catch(
      () => undefined,
    );
    throw err;
  }

  await LeadFormSubmissionModel.updateOne(
    { formKey: form.formKey, submissionId },
    { $set: { status: 'done', lockedUntil: new Date(0) } },
  );
  await LeadFormModel.updateOne(
    { _id: form._id },
    { $inc: { submissionCount: 1 }, $set: { lastSubmissionAt: new Date() } },
  );
  return outcome;
}

function readHeaderKey(v: string | null): string | null {
  return v && /^[A-Za-z0-9_-]{16,64}$/.test(v) ? v : null;
}

/**
 * First caller wins: 'first'. A repeat of a finished submission: 'replay' (no side effects).
 * A repeat while the first is still running waits briefly, then reports a conflict. The same id
 * with a different phone is refused (someone is reusing ids).
 */
async function claimSubmission(
  formKey: string,
  submissionId: string,
  phoneHash: string,
  ttlMs: number,
): Promise<'first' | 'replay'> {
  const now = Date.now();
  try {
    await LeadFormSubmissionModel.create({
      formKey,
      submissionId,
      phoneHash,
      status: 'processing',
      lockedUntil: new Date(now + LOCK_MS),
      expiresAt: new Date(now + ttlMs),
    });
    return 'first';
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
  }
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const row = await LeadFormSubmissionModel.findOne({ formKey, submissionId }).lean();
    if (!row) return claimSubmission(formKey, submissionId, phoneHash, ttlMs);
    if (row.phoneHash !== phoneHash)
      throw new ConflictError('This submission id was used for a different request', {
        code: ERROR_CODES.IDEMPOTENCY_KEY_REUSED,
      });
    if (row.status === 'done') return 'replay';
    if (row.lockedUntil.getTime() < Date.now()) {
      // The first request crashed: take over the lock.
      const taken = await LeadFormSubmissionModel.findOneAndUpdate(
        { formKey, submissionId, status: 'processing', lockedUntil: { $lt: new Date() } },
        { $set: { lockedUntil: new Date(Date.now() + LOCK_MS) } },
      );
      if (taken) return 'first';
    }
    if (Date.now() > deadline)
      throw new ConflictError('This submission is still being processed', {
        code: ERROR_CODES.IDEMPOTENCY_IN_PROGRESS,
        headers: { 'Retry-After': '2' },
      });
    await sleep(100);
  }
}
