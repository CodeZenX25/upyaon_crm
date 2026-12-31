// Repairs consent and form answers of leads imported from Meta before both were stored properly.
// Dry run (changes nothing):  pnpm --filter @re-crm/api meta:backfill
// Write the changes:          pnpm --filter @re-crm/api meta:backfill --confirm-apply
// ADMIN_EMAIL must name an active ADMIN; the audit entries carry that person's id.
import { connectDb, disconnectDb } from '../src/lib/db';
import { UserModel } from '../src/models/user.model';
import { backfillMetaLeads } from '../src/services/meta/backfill.service';

const args = process.argv.slice(2).filter((a) => a !== '--');
const unknown = args.filter((a) => a !== '--confirm-apply');
const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
if (unknown.length > 0 || !email) {
  console.error(
    unknown.length > 0
      ? `Unknown option: ${unknown.join(' ')}. The only option is --confirm-apply.`
      : 'Set ADMIN_EMAIL to the email of an active ADMIN.',
  );
  process.exit(1);
}

try {
  await connectDb();
  const admin = await UserModel.findOne({ email, status: 'active', roles: 'ADMIN' }).lean();
  if (!admin) throw new Error('ADMIN_EMAIL is not an active ADMIN');
  const r = await backfillMetaLeads(
    {
      id: String(admin._id),
      roles: admin.roles,
      teamId: admin.teamId ? String(admin.teamId) : null,
    },
    { apply: args.includes('--confirm-apply') },
    { ip: 'cli' },
  );
  console.log(r.applied ? 'APPLIED' : 'DRY RUN: nothing was changed');
  console.log(`Meta leads checked: ${r.checked}`);
  console.log(`Leads ${r.applied ? 'changed' : 'that would change'}: ${r.changed}`);
  console.log(`  consent: ${r.consentChanged}`);
  console.log(`  form answers: ${r.answersChanged}`);
  r.examples.forEach((e, i) => {
    console.log(`\nExample ${i + 1}: lead ${e.leadId}`);
    if (e.consent) console.log(`  consent: ${e.consent.before}\n        -> ${e.consent.after}`);
    for (const a of e.answers)
      console.log(`  "${a.key}": "${a.before}"\n        -> "${a.label}": "${a.after}"`);
    for (const [f, v] of Object.entries(e.fields)) console.log(`  ${f}: (empty) -> ${v}`);
  });
  if (!r.applied && r.changed > 0)
    console.log('\nTo write these changes, run again with --confirm-apply');
} catch (err) {
  console.error(
    `Failed: ${err instanceof Error ? `${err.name}: ${err.message}` : 'unknown error'}`,
  );
  process.exitCode = 1;
} finally {
  await disconnectDb();
}
