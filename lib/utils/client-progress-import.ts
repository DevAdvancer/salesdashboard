import type { ProgressEntry, ProgressStatus } from '@/lib/client-progress';

export type ProgressImportRow = { sheet: string; row: number; name: string; marketingTl: string; recruiter: string; status: string; started: string; email: string; phone: string };
export type ImportIdentity = { $id: string; candidateName: string; email: string; phone: string };
export function importName(value: string) { return value.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, ''); }
export function importPhone(value: string) { const digits = value.replace(/\D/g, ''); return digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits; }
export function importEmail(value: string) { return value.trim().toLowerCase(); }
/** Appwrite fills the optional date's empty-string default when updating older null rows. */
export function comparableProgressImportEntry(entry: Record<string, unknown>) {
  return Object.fromEntries(Object.entries({ ...entry, marketingStartedOn: entry.marketingStartedOn ?? '' }).filter(([key]) => !key.startsWith('$')).sort(([a], [b]) => a.localeCompare(b)));
}
export function mapImportStatus(value: string): ProgressStatus | undefined {
  if (!value.trim()) return undefined;
  const mapping: Record<string, ProgressStatus> = { active: 'Marketing in progress', marketinginprogress: 'Marketing in progress', new: 'New', placed: 'Placed', backout: 'Backout', backedout: 'Backout', hold: 'Hold', temphold: 'Temp Hold', lowpriority: 'Low priority' };
  const status = mapping[importName(value)];
  if (!status) throw new Error(`Unrecognized spreadsheet status: ${value}`);
  return status;
}

/** An identity pointing at two records is a conflict, never a first-match choice. */
export function matchImportClient<T extends ImportIdentity>(row: ProgressImportRow, records: readonly T[]) {
  const evidence = [
    { by: 'email', value: importEmail(row.email), normalize: importEmail, field: 'email' as const },
    { by: 'phone', value: importPhone(row.phone), normalize: importPhone, field: 'phone' as const },
    { by: 'name', value: importName(row.name), normalize: importName, field: 'candidateName' as const },
  ].map(rule => ({ by: rule.by, matches: rule.value ? records.filter(record => rule.normalize(record[rule.field] || '') === rule.value) : [] }));
  const candidates = [...new Map(evidence.flatMap(item => item.matches).map(record => [record.$id, record])).values()];
  if (candidates.length > 1) return { kind: 'ambiguous' as const, candidates };
  if (!candidates.length) return { kind: 'unmatched' as const, candidates };
  return { kind: 'matched' as const, record: candidates[0], by: evidence.find(item => item.matches.length)!.by };
}

export function progressImportPatch(row: ProgressImportRow, entry: ProgressEntry) {
  const proposed: Partial<Pick<ProgressEntry, 'marketingTl' | 'recruiterName' | 'progressStatus' | 'marketingStartedOn'>> = {};
  if (row.marketingTl.trim()) proposed.marketingTl = row.marketingTl.trim();
  if (row.recruiter.trim()) proposed.recruiterName = row.recruiter.trim();
  const status = mapImportStatus(row.status);
  if (status) proposed.progressStatus = status;
  if (row.started) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.started) || !Number.isFinite(Date.parse(row.started)) || new Date(`${row.started}T12:00:00Z`).toISOString().slice(0, 10) !== row.started) throw new Error(`Invalid marketing date at row ${row.row}.`);
    proposed.marketingStartedOn = row.started;
  }
  if ((proposed.marketingTl?.length || 0) > 200 || (proposed.recruiterName?.length || 0) > 200) throw new Error(`Name exceeds schema length at row ${row.row}.`);
  return Object.fromEntries(Object.entries(proposed).filter(([field, value]) => entry[field as keyof ProgressEntry] !== value)) as typeof proposed;
}
