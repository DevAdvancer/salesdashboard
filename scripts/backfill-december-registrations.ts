import { Client, Databases, Query } from 'node-appwrite';
import { COLLECTIONS, DATABASE_ID } from '@/lib/constants/appwrite';
import { listAllDocuments } from '@/lib/server/appwrite-pagination';
import { paymentBusinessDate } from '@/lib/utils/target-payment-attribution';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';

// Preview with bun scripts/backfill-december-registrations.ts. Apply with --apply --plan=<preview hash>.
const databases = new Databases(new Client()
  .setEndpoint(process.env.NEXT_PUBLIC_APPWRITE_ENDPOINT!)
  .setProject(process.env.NEXT_PUBLIC_APPWRITE_PROJECT_ID!)
  .setKey(process.env.APPWRITE_API_KEY!));

const docs = await listAllDocuments<{
  $id: string; $updatedAt: string; paymentPlan: string; updates: string; createdAt: string; status: string;
}>({
  databases, databaseId: DATABASE_ID, collectionId: COLLECTIONS.CLIENT_PAYMENTS,
  queries: [Query.orderAsc('$id'), Query.select(['$id', '$updatedAt', 'paymentPlan', 'updates', 'createdAt', 'status'])],
  pageLimit: 500, requireComplete: true,
});
const changes = [];
let december = 0, already = 0, exceptions = 0, firstDay = 0;
for (const doc of docs) {
  const plan = JSON.parse(doc.paymentPlan);
  const updates = JSON.parse(doc.updates || '[]');
  const initial = updates.at(-1);
  const date = paymentBusinessDate(initial?.paymentDate || initial?.createdAt || doc.createdAt);
  if (!date.startsWith('2026-12-')) continue;
  december++;
  if (plan.upfrontAmount !== 199 && initial?.amount !== 199) continue;
  if (plan.paymentType === 'registration') { already++; continue; }
  if (plan.upfrontAmount !== 199 || initial?.amount !== 199 || initial.sourceFollowupId ||
      updates.length !== 1 || doc.status !== 'fully_paid' || initial.status !== 'fully_paid') {
    exceptions++;
    continue;
  }
  if (date === '2026-12-01') firstDay++;
  changes.push({ id: doc.$id, version: doc.$updatedAt, before: doc.paymentPlan,
    after: JSON.stringify({ ...plan, paymentType: 'registration' }) });
}
const hash = createHash('sha256').update(JSON.stringify(changes)).digest('hex');
console.info({ december, already, exceptions, convert: changes.length, firstDay, hash });
if (process.argv.includes('--apply') && changes.length) {
  if (!process.argv.includes('--plan=' + hash)) throw new Error('Review the current dry run first.');
  await mkdir('outputs', { recursive: true });
  await writeFile('outputs/dec-registration-' + hash + '.json', JSON.stringify(changes), { flag: 'wx' });
  for (const change of changes) {
    const current = await databases.getDocument(DATABASE_ID, COLLECTIONS.CLIENT_PAYMENTS, change.id);
    if (current.$updatedAt !== change.version) throw new Error('Payment changed. Repeat dry run.');
    await databases.updateDocument(DATABASE_ID, COLLECTIONS.CLIENT_PAYMENTS, change.id, { paymentPlan: change.after });
  }
  console.info('Updated', changes.length);
}
