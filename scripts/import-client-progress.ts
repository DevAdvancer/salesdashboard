/** Reviewed one-time spreadsheet import. Bare command is read-only; --apply requires the dry-run hash. */
import dotenv from 'dotenv';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { Client, Databases, type Models } from 'node-appwrite';
import { z } from 'zod';
import { matchImportClient, progressImportPatch, comparableProgressImportEntry } from '../lib/utils/client-progress-import';
import type { ProgressEntry } from '../lib/client-progress';
import { isProgressEligible } from '../lib/client-progress';
import { closedClient } from '../lib/server/client-progress-sync';
import { withProgressLock, progressAudit } from '../lib/server/client-progress-store';

dotenv.config({ path: '.env', quiet: true });
dotenv.config({ path: '.env.local', override: true, quiet: true });
const arg = (name: string) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const apply = process.argv.includes('--apply');
const output = path.resolve(arg('output') || 'outputs/client-progress-workbook-import');
mkdirSync(output, { recursive: true });
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
type Entry = Models.Document & ProgressEntry;
type Lead = Models.Document & { data: string; isClosed: boolean; status: string; assignedToId: string; ownerId: string };
type Change = { id: string; name: string; rows: number[]; by: string; version: string; before: Entry; patch: ReturnType<typeof progressImportPatch>; leadVersion?: string };
type Skipped = { row: number; name: string; reason: string; candidates?: string[]; leadStatus?: string };
const safeEntry = comparableProgressImportEntry;
const rowSchema = z.object({ sheet: z.string(), row: z.number().int().positive(), name: z.string(), marketingTl: z.string(), recruiter: z.string(), status: z.string(), started: z.string(), email: z.string(), phone: z.string() }).strict();
const sourceSchema = z.object({ source: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/), rows: z.array(rowSchema) }).strict();
function csv(rows: Skipped[]) {
  const quote = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;
  return '\uFEFF' + [['Spreadsheet row', 'Client name', 'Reason', 'Lead status', 'Possible matching clients'], ...rows.map(row => [row.row, row.name, row.reason, row.leadStatus || '', row.candidates?.join('; ') || ''])].map(row => row.map(quote).join(',')).join('\r\n');
}
async function main() {
  const { COLLECTIONS, DATABASE_ID } = await import('../lib/constants/appwrite');
  const planFile = path.join(output, 'plan.json');
  if (!apply) {
    const source = sourceSchema.parse(json(arg('source') || 'outputs/client-progress-import-source.json'));
    if (createHash('sha256').update(readFileSync(source.source)).digest('hex') !== source.sha256) throw new Error('Workbook changed after extraction. Extract it again.');
    const snapshot = json(arg('snapshot') || 'outputs/client-progress-import-snapshot.json') as { at: string; entries: Entry[] };
    const leadsSnapshot = json(arg('leads') || 'outputs/client-progress-import-leads.json') as { at: string; leads: Lead[] };
    for (const at of [snapshot.at, leadsSnapshot.at]) if (!Number.isFinite(Date.parse(at)) || Date.now() - Date.parse(at) > 3_600_000) throw new Error('Read snapshots must be less than one hour old.');
    const leads = new Map(leadsSnapshot.leads.map(lead => [lead.$id, lead]));
    const leadIdentities = leadsSnapshot.leads.map(lead => {
      let data: Record<string, unknown> = {}; try { data = JSON.parse(lead.data || '{}'); } catch { /* Retain the lead for source eligibility only. */ }
      const text = (...fields: string[]) => fields.map(field => data[field]).find(value => typeof value === 'string' && value.trim()) as string || '';
      return { $id: lead.$id, candidateName: text('name', 'fullName', 'candidateName', 'clientName') || `${text('firstName')} ${text('lastName')}`.trim(), email: text('email', 'emailAddress'), phone: text('phone', 'phoneNumber', 'mobile'), lead };
    });
    const skipped: Skipped[] = [], unchanged: { row: number; name: string }[] = [], duplicates: { row: number; firstRow: number; name: string }[] = [];
    const seen = new Map<string, number>(), operations: Change[] = [];
    let blankRows = 0;
    for (const row of source.rows) {
      if (!row.name.trim()) { blankRows++; continue; }
      const key = hash(Object.fromEntries(Object.entries(row).filter(([field]) => field !== 'row' && field !== 'sheet')));
      if (seen.has(key)) { duplicates.push({ row: row.row, firstRow: seen.get(key)!, name: row.name }); continue; }
      seen.set(key, row.row);
      const match = matchImportClient(row, snapshot.entries);
      if (match.kind === 'ambiguous') { skipped.push({ row: row.row, name: row.name, reason: 'Conflicting client identity in spreadsheet', candidates: match.candidates.map(entry => entry.candidateName) }); continue; }
      if (match.kind === 'unmatched') {
        const leadMatch = matchImportClient(row, leadIdentities);
        skipped.push({ row: row.row, name: row.name,
          reason: leadMatch.kind === 'unmatched' ? 'Not found in Client Progress or Leads' : leadMatch.kind === 'ambiguous' ? 'No Client Progress entry; ambiguous Leads match' : 'Found in Leads only; no Client Progress entry',
          ...(leadMatch.kind === 'matched' ? { leadStatus: leadMatch.record.lead.status, candidates: [leadMatch.record.candidateName] } : { candidates: leadMatch.candidates.map(item => item.candidateName) }) });
        continue;
      }
      const entry = match.record, lead = entry.leadId ? leads.get(entry.leadId) : undefined;
      if (!entry.eligible || entry.department !== 'sales' || !isProgressEligible(entry.progressStatus) || (entry.leadId && (!lead || !closedClient(lead) || (!entry.assignmentOverride && (lead.assignedToId || lead.ownerId) !== entry.salespersonId)))) {
        skipped.push({ row: row.row, name: row.name, reason: 'Existing client is excluded, reopened or has a changed source assignment' }); continue;
      }
      const patch = progressImportPatch(row, entry);
      if (!Object.keys(patch).length) { unchanged.push({ row: row.row, name: row.name }); continue; }
      operations.push({ id: entry.$id, name: entry.candidateName, rows: [row.row], by: match.by, version: entry.$updatedAt, before: entry, patch, ...(lead ? { leadVersion: lead.$updatedAt } : {}) });
    }
    const grouped = new Map<string, Change[]>();
    for (const op of operations) grouped.set(op.id, [...(grouped.get(op.id) || []), op]);
    const updates: Change[] = [];
    for (const group of grouped.values()) {
      if (group.length === 1) { updates.push(group[0]); continue; }
      if (group.every(op => hash(op.patch) === hash(group[0].patch))) updates.push({ ...group[0], rows: group.flatMap(op => op.rows) });
      else for (const op of group) skipped.push({ row: op.rows[0], name: op.name, reason: 'Multiple spreadsheet rows propose conflicting updates to one client' });
    }
    const statusCounts: Record<string, number> = {};
    for (const op of updates) { const status = op.patch.progressStatus || op.before.progressStatus; statusCounts[status] = (statusCounts[status] || 0) + 1; }
    const body = { createdAt: new Date().toISOString(), databaseId: DATABASE_ID, sourceWorkbook: source.source, sourceHash: source.sha256, rowsHash: hash(source.rows), snapshotAt: snapshot.at, leadsSnapshotAt: leadsSnapshot.at, updates, skipped, unchanged, duplicates,
      summary: { namedRows: source.rows.length - blankRows, blankRows, exactDuplicates: duplicates.length, updates: updates.length, unchanged: unchanged.length, skipped: skipped.length, missingDatabase: skipped.filter(row => row.reason === 'Not found in Client Progress or Leads').length, leadsOnly: skipped.filter(row => row.reason.startsWith('Found in Leads only')).length, statusCounts } };
    const plan = { hash: hash(body), body };
    writeFileSync(planFile, JSON.stringify(plan, null, 2));
    writeFileSync(path.join(output, 'not-found-in-database.csv'), csv(skipped.filter(row => row.reason === 'Not found in Client Progress or Leads')));
    writeFileSync(path.join(output, 'skipped-clients.csv'), csv(skipped));
    writeFileSync(path.join(output, 'preview.md'), `# Client Progress import preview\n\n${JSON.stringify(body.summary, null, 2)}\n\nOnly Marketing TL, Recruiter, Progress status and nonblank Marketing start date may change. Salesperson, contact details, lead records and feedback are preserved. No clients are created.\n\nPlan: ${plan.hash}\n\n` + updates.map(op => `- Row ${op.rows.join(', ')}: ${op.name}: ${JSON.stringify(op.patch)}`).join('\n'));
    console.log(JSON.stringify({ mode: 'DRY RUN — no database writes', ...body.summary, planHash: plan.hash, output }, null, 2));
    return;
  }
  const plan = json(planFile);
  if (!arg('plan') || plan.hash !== arg('plan') || hash(plan.body) !== plan.hash) throw new Error('Apply requires the exact reviewed dry-run hash.');
  const body = plan.body as { databaseId: string; createdAt: string; sourceWorkbook: string; sourceHash: string; updates: Change[] };
  if (body.databaseId !== DATABASE_ID || Date.now() - Date.parse(body.createdAt) > 3_600_000) throw new Error('Plan targets another database or is older than one hour.');
  if (createHash('sha256').update(readFileSync(body.sourceWorkbook)).digest('hex') !== body.sourceHash) throw new Error('Workbook changed after the dry run.');
  const db = new Databases(new Client().setEndpoint(process.env.NEXT_PUBLIC_APPWRITE_ENDPOINT!).setProject(process.env.NEXT_PUBLIC_APPWRITE_PROJECT_ID!).setKey(process.env.APPWRITE_API_KEY!));
  const actor = { $id: 'system:client-progress-import', name: 'Client Progress spreadsheet import' };
  const previous = existsSync(path.join(output, 'apply-results.json')) ? json(path.join(output, 'apply-results.json')) : null;
  const verified = new Set<string>(previous?.planHash === plan.hash ? previous.results.filter((row: { result: string }) => ['updated and verified', 'already applied'].includes(row.result)).map((row: { id: string }) => row.id) : []);
  const results: { id: string; name: string; result: string }[] = [];
  for (let offset = 0; offset < body.updates.length; offset += 4) {
    const batch = await Promise.allSettled(body.updates.slice(offset, offset + 4).map(async op => {
      // A persisted successful result needs no further mutation/lock; the final read-back verifies it again.
      if (verified.has(op.id)) return { id: op.id, name: op.name, result: 'already applied' };
      return withProgressLock(db, op.id, async () => {
      if (Object.keys(op.patch).some(key => !['marketingTl', 'recruiterName', 'progressStatus', 'marketingStartedOn'].includes(key))) throw new Error('Plan contains a forbidden field.');
      const current = await db.getDocument<Entry>(DATABASE_ID, COLLECTIONS.CLIENT_PROGRESS, op.id);
      const afterHash = hash(safeEntry({ ...op.before, ...op.patch }));
      if (hash(safeEntry(current)) === afterHash) {
        if (!verified.has(op.id)) await progressAudit(db, op.id, actor, 'SPREADSHEET_IMPORT_VERIFIED', { workbookHash: body.sourceHash, spreadsheetRows: op.rows, recoveredAfterInterruptedVerification: true });
        return { id: op.id, name: op.name, result: 'already applied' };
      }
      if (current.$updatedAt !== op.version || hash(safeEntry(current)) !== hash(safeEntry(op.before))) throw new Error(`Row ${op.rows.join(',')}: Client changed after preview.`);
      if (!current.eligible || current.department !== 'sales' || !isProgressEligible(current.progressStatus)) throw new Error(`Row ${op.rows.join(',')}: Client is excluded.`);
      if (current.leadId) {
        const lead = await db.getDocument<Lead>(DATABASE_ID, COLLECTIONS.LEADS, current.leadId);
        if (lead.$updatedAt !== op.leadVersion || !closedClient(lead) || (!current.assignmentOverride && (lead.assignedToId || lead.ownerId) !== current.salespersonId)) throw new Error(`Row ${op.rows.join(',')}: Source lead changed after preview.`);
      }
      const changes = Object.fromEntries(Object.entries(op.patch).map(([field, to]) => [field, { from: current[field as keyof Entry] ?? '', to }]));
      const detail = { workbookHash: body.sourceHash, spreadsheetRows: op.rows, changes };
      await progressAudit(db, op.id, actor, 'SPREADSHEET_IMPORT_ATTEMPT', detail);
      const saved = await db.updateDocument<Entry>(DATABASE_ID, COLLECTIONS.CLIENT_PROGRESS, op.id, op.patch);
      if (hash(safeEntry(saved)) !== afterHash) throw new Error(`Row ${op.rows.join(',')}: Saved fields differ from the reviewed plan.`);
      await progressAudit(db, op.id, actor, 'SPREADSHEET_IMPORT', detail);
      return { id: op.id, name: op.name, result: 'updated and verified' };
      });
    }));
    for (let index = 0; index < batch.length; index++) {
      const result = batch[index];
      results.push(result.status === 'fulfilled' ? result.value : { id: body.updates[offset + index].id, name: body.updates[offset + index].name, result: result.reason instanceof Error ? result.reason.message : 'Import failed; review this row.' });
    }
    writeFileSync(path.join(output, 'apply-results.json'), JSON.stringify({ planHash: plan.hash, at: new Date().toISOString(), results }, null, 2));
    if (batch.some(result => result.status === 'rejected')) throw new Error('Import stopped after a failed batch. Successful rows are recorded; rerun the same plan only after reviewing the failure.');
  }
  console.log(JSON.stringify({ mode: 'APPLIED', updated: results.filter(row => row.result === 'updated and verified').length, alreadyApplied: results.filter(row => row.result === 'already applied').length, skipped: plan.body.skipped.length, created: 0, planHash: plan.hash, output }, null, 2));
}
main().catch(error => { console.error(error instanceof Error ? error.message : 'Import failed.'); process.exitCode = 1; });
