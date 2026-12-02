import fc from 'fast-check';
import { matchImportClient, mapImportStatus, progressImportPatch, comparableProgressImportEntry, type ProgressImportRow } from '@/lib/utils/client-progress-import';
import type { ProgressEntry } from '@/lib/client-progress';
const row: ProgressImportRow = { sheet: 'Sheet1', row: 2, name: 'A Client', email: 'client@example.com', phone: '1234567890', status: 'Active', marketingTl: 'Marketing TL', recruiter: 'Recruiter', started: '2026-10-07' };
test('conflicting name and contact evidence never select a different client', () => {
  fc.assert(fc.property(fc.uuid(), fc.uuid(), (a, b) => {
    fc.pre(a !== b);
    const records = [{ $id: a, candidateName: row.name, email: '', phone: '' }, { $id: b, candidateName: 'Another client', email: row.email, phone: row.phone }];
    expect(matchImportClient(row, records).kind).toBe('ambiguous');
    expect(matchImportClient(row, [...records].reverse()).kind).toBe('ambiguous');
  }));
});
test('import patches never change ownership, identity, feedback or blank source fields', () => {
  fc.assert(fc.property(fc.uuid(), fc.string(), fc.string(), (ownerId, feedback, existingTl) => {
    const entry = { salespersonId: ownerId, candidateName: 'Existing name', email: 'original@example.com', phone: '5555555555', finalFeedback: feedback, marketingTl: existingTl, recruiterName: 'Existing recruiter', progressStatus: 'New', marketingStartedOn: '' } as ProgressEntry;
    const patch = progressImportPatch({ ...row, marketingTl: '', recruiter: '' }, entry);
    expect(Object.keys(patch).sort()).toEqual(['marketingStartedOn', 'progressStatus']);
    expect({ ...entry, ...patch }).toEqual({ ...entry, marketingStartedOn: row.started, progressStatus: 'Marketing in progress' });
    expect(progressImportPatch({ ...row, marketingTl: '', recruiter: '', status: '', started: '' }, entry)).toEqual({});
  }));
});
test.each([['Active', 'Marketing in progress'], ['Low Priority', 'Low priority'], ['Temp.Hold', 'Temp Hold'], ['Hold', 'Hold'], ['Backout', 'Backout'], ['New', 'New']])('maps %s to the existing dropdown %s', (input, expected) => expect(mapImportStatus(input)).toBe(expected));
test('rejects unknown statuses and invalid dates rather than inventing a default', () => {
  expect(() => mapImportStatus('Unknown')).toThrow('Unrecognized');
  expect(() => progressImportPatch({ ...row, started: '2026-02-30' }, {} as ProgressEntry)).toThrow('Invalid');
});
test('read-back comparison accepts only equivalent empty dates and still detects other field changes', () => {
  fc.assert(fc.property(fc.string(), fc.string(), (name, owner) => {
    const entry = { candidateName: name, salespersonId: owner, marketingStartedOn: null };
    expect(comparableProgressImportEntry(entry)).toEqual(comparableProgressImportEntry({ ...entry, marketingStartedOn: '', $updatedAt: 'new version' }));
    expect(comparableProgressImportEntry(entry)).not.toEqual(comparableProgressImportEntry({ ...entry, salespersonId: owner + 'x' }));
    expect(comparableProgressImportEntry(entry)).not.toEqual(comparableProgressImportEntry({ ...entry, marketingStartedOn: '2026-10-07' }));
  }));
});
