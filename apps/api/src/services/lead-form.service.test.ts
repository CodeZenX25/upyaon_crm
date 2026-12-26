import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES, FORM_KEY_PATTERN, LeadFormBodySchema } from '@re-crm/shared';
import type { LeadFormInput, Role } from '@re-crm/shared';
import { LeadFormModel } from '../models/lead-form.model';
import { auditActions, meta } from '../test/auth-helpers';
import { closeTestDb, openTestDb } from '../test/db';
import { clearLeadData, initLeadModels, makeActor } from '../test/lead-helpers';
import {
  createLeadForm,
  deleteLeadForm,
  generateFormKey,
  getFormSnippets,
  getLeadForm,
  listLeadForms,
  updateLeadForm,
} from './lead-form.service';

const body = (over: Partial<LeadFormInput> = {}) =>
  LeadFormBodySchema.parse({
    name: 'Landing page',
    consentText: 'I agree to be contacted about this project.',
    allowedOrigins: ['https://www.example.com'],
    ...over,
  });

beforeAll(async () => {
  await openTestDb();
  await initLeadModels();
});
afterAll(closeTestDb);
beforeEach(clearLeadData);

const as = (role: Role) => makeActor([role]);

describe('form keys', () => {
  it('are unguessable, URL safe and unique', () => {
    const keys = new Set(Array.from({ length: 2000 }, generateFormKey));
    expect(keys.size).toBe(2000);
    for (const k of keys) expect(k).toMatch(FORM_KEY_PATTERN);
  });
});

describe('create / read / update / delete', () => {
  it('creates a form with a generated key and an audit entry', async () => {
    const { actor } = await as('ADMIN');
    const form = await createLeadForm(actor, body(), meta);
    expect(form.formKey).toMatch(FORM_KEY_PATTERN);
    expect(form).toMatchObject({ status: 'active', submissionCount: 0, captchaRequired: false });
    expect(await auditActions({ action: 'leadform.created' })).toEqual(['leadform.created']);
    expect((await getLeadForm(actor, form.id)).formKey).toBe(form.formKey);
  });

  it('the key can never be changed by an update', async () => {
    const { actor } = await as('ADMIN');
    const form = await createLeadForm(actor, body(), meta);
    const updated = await updateLeadForm(
      actor,
      form.id,
      { name: 'Renamed', allowedOrigins: ['https://other.example'], status: 'paused' },
      meta,
    );
    expect(updated).toMatchObject({
      formKey: form.formKey,
      name: 'Renamed',
      status: 'paused',
      allowedOrigins: ['https://other.example'],
    });
    expect(await auditActions({ action: 'leadform.updated' })).toHaveLength(1);
  });

  it('soft-deletes: gone from list and get, still in the database', async () => {
    const { actor } = await as('ADMIN');
    const form = await createLeadForm(actor, body(), meta);
    await deleteLeadForm(actor, form.id, meta);
    await expect(getLeadForm(actor, form.id)).rejects.toMatchObject({ status: 404 });
    expect((await listLeadForms(actor, new URLSearchParams())).items).toHaveLength(0);
    expect(await LeadFormModel.findById(form.id).withDeleted()).not.toBeNull();
    await expect(deleteLeadForm(actor, form.id, meta)).rejects.toMatchObject({ status: 404 });
    expect(await auditActions({ action: 'leadform.deleted' })).toHaveLength(1);
  });

  it('lists with pagination, a status filter and a sort whitelist', async () => {
    const { actor } = await as('MARKETING');
    for (let i = 0; i < 3; i += 1) await createLeadForm(actor, body({ name: `F${i}` }), meta);
    await createLeadForm(actor, body({ name: 'Paused', status: 'paused' }), meta);
    const all = await listLeadForms(actor, new URLSearchParams('pageSize=2&sort=name'));
    expect(all.items).toHaveLength(2);
    expect(all.total).toBe(4);
    const paused = await listLeadForms(actor, new URLSearchParams('filter[status]=paused'));
    expect(paused.items.map((f) => f.name)).toEqual(['Paused']);
    await expect(
      listLeadForms(actor, new URLSearchParams('sort=consentText')),
    ).rejects.toMatchObject({ status: 422 });
  });
});

describe('validation against the database', () => {
  it('refuses an unknown project and inactive or non-agent assignees', async () => {
    const { actor } = await as('ADMIN');
    await expect(
      createLeadForm(actor, body({ projectId: 'a'.repeat(24) }), meta),
    ).rejects.toMatchObject({ status: 422 });
    const viewer = await as('VIEWER');
    await expect(
      createLeadForm(
        actor,
        body({ assignment: { strategy: 'round_robin', agentIds: [viewer.id] } }),
        meta,
      ),
    ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_ASSIGNEE });
    await expect(
      createLeadForm(
        actor,
        body({ assignment: { strategy: 'by_load', agentIds: ['b'.repeat(24)] } }),
        meta,
      ),
    ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_ASSIGNEE });
    const agent = await as('AGENT');
    const ok = await createLeadForm(
      actor,
      body({ assignment: { strategy: 'by_load', agentIds: [agent.id] } }),
      meta,
    );
    expect(ok.assignment).toEqual({ strategy: 'by_load', agentIds: [agent.id] });
  });
});

describe('permissions', () => {
  it.each<[Role, boolean, boolean]>([
    ['ADMIN', true, true],
    ['MARKETING', true, true],
    ['SALES_MANAGER', true, false],
    ['VIEWER', true, false],
    ['AGENT', false, false],
    ['PARTNER', false, false],
  ])('%s: read=%s manage=%s', async (role, canRead, canManage) => {
    const admin = await as('ADMIN');
    const form = await createLeadForm(admin.actor, body(), meta);
    const { actor } = await as(role);
    const read = listLeadForms(actor, new URLSearchParams());
    if (canRead) await expect(read).resolves.toBeTruthy();
    else await expect(read).rejects.toMatchObject({ status: 403 });
    const write = createLeadForm(actor, body(), meta);
    if (canManage) await expect(write).resolves.toBeTruthy();
    else await expect(write).rejects.toMatchObject({ status: 403 });
    if (!canManage) {
      await expect(updateLeadForm(actor, form.id, { name: 'x' }, meta)).rejects.toMatchObject({
        status: 403,
      });
      await expect(deleteLeadForm(actor, form.id, meta)).rejects.toMatchObject({ status: 403 });
    }
  });
});

describe('snippets', () => {
  it('are generated from the settings, escaped, and point at the public endpoint', async () => {
    const { actor } = await as('ADMIN');
    const evil = `"><script>alert(1)</script>`;
    const form = await createLeadForm(
      actor,
      body({
        name: evil,
        consentText: `I agree ${evil}`,
        fields: [
          { key: 'name', label: evil, required: true },
          { key: 'phone', label: 'Phone', required: true },
          { key: 'purpose', label: 'Purpose', required: false },
        ],
      }),
      meta,
    );
    const s = await getFormSnippets(actor, form.id);
    expect(s.endpoint).toBe(`http://localhost:3001/api/public/leads/${form.formKey}`);
    expect(s.scriptUrl).toBe('http://localhost:3001/api/public/forms/embed.js');
    expect(s.html).toContain(`action="${s.endpoint}"`);
    expect(s.html).toContain('name="company_website"');
    expect(s.html).toContain('<select');
    expect(s.html).not.toContain(evil);
    expect(s.html.match(/<script>/g)).toHaveLength(1);
    expect(s.embed).toContain(`data-form-key="${form.formKey}"`);
    expect(s.embed).not.toContain(evil);
    await expect(getFormSnippets(actor, 'c'.repeat(24))).rejects.toMatchObject({ status: 404 });
  });
});
