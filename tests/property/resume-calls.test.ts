/** @jest-environment node */
import fc from 'fast-check';
import { Query } from 'node-appwrite';
import { REQUIRED_DOCUMENTS } from '@/lib/constants/call-request-documents';
import { COLLECTIONS } from '@/lib/constants/appwrite';
import { getAuthenticatedUserDoc } from '@/lib/server/current-user';
import { scheduleResumeDeadline } from '@/lib/server/resume-deadline';
import { createAdminClient } from '@/lib/server/appwrite';
import { createNotificationsForRecipients } from '@/lib/server/notifications';
import { createCallRequestAction, createResumeAdminCallAction, listCallRequestsAction, assignCallRequestAction, createProfileFromCallRequestAction, updateCallRequestStatusAction } from '@/app/actions/call-requests';
import { resumeCallSource, parseResumeCallChat } from '@/lib/utils/resume-call-source';
import { createResumeProfileAction } from '@/app/actions/resume-profiles';
import { canAssignCalls, canHandleCall, canReceiveCall } from '@/lib/utils/call-assignment';

jest.mock('@/lib/server/resume-deadline', () => ({ scheduleResumeDeadline: jest.fn() }));
jest.mock('next/server', () => ({ after: jest.fn() }));
jest.mock('@/lib/server/current-user', () => ({ getAuthenticatedUserDoc: jest.fn() }));
jest.mock('@/lib/server/appwrite', () => ({ createAdminClient: jest.fn() }));
jest.mock('@/lib/server/notifications', () => ({ createNotificationsForRecipients: jest.fn() }));
jest.mock('@/lib/services/audit-service', () => ({ logAction: jest.fn() }));

const senior = { $id: 'senior', role: 'senior_tl', name: 'Senior', department: 'resume' } as const;
const tl = { ...senior, $id: 'tl', role: 'team_lead', name: 'Lead' } as const;
const agent = { ...tl, $id: 'agent', role: 'agent' } as const;
const call = { $id: 'call', clientName: 'Sample', status: 'call_done', assignedToId: null, leadId: 'lead' };
const db = { getDocument: jest.fn(), listDocuments: jest.fn(), createDocument: jest.fn(), updateDocument: jest.fn() };
beforeEach(() => {
  jest.resetAllMocks();
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue(senior);
  (createAdminClient as jest.Mock).mockResolvedValue({ databases: { ...db, uncachedReads: db } });
  db.getDocument.mockImplementation(async (_, collection, id) => collection === COLLECTIONS.CALL_REQUESTS ? call : [senior, tl, agent].find(u => u.$id === id));
  db.listDocuments.mockImplementation(async (_, collection) => ({ documents: collection === COLLECTIONS.USERS ? [senior, tl] : [] }));
  db.createDocument.mockImplementation(async (_, __, id, data) => ({ $id: id, ...data }));
});

it('allows Resume agents to work unassigned calls and keeps assignment inside Resume', () => {
  fc.assert(fc.property(fc.constantFrom(senior, tl, agent), fc.constantFrom('resume' as const, 'sales' as const), fc.boolean(), (actor, department, isActive) => {
    const viewer = { ...actor, department };
    const lead = actor !== agent && department === 'resume';
    expect(canAssignCalls(viewer)).toBe(lead);
    expect(canHandleCall(viewer, call)).toBe(department === 'resume');
    expect(canHandleCall(viewer, { assignedToId: viewer.$id })).toBe(department === 'resume');
    expect(canReceiveCall(senior, { ...actor, department, isActive })).toBe(isActive && department === 'resume');
    expect(canReceiveCall(tl, { ...actor, department, isActive })).toBe(isActive && department === 'resume' && actor !== senior);
  }));
});

it('creates an unassigned call without a broadcast notification', async () => {
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue({ ...agent, department: 'sales' });
  const result = await createCallRequestAction({ leadId: 'lead', clientName: 'Sample', documentsChecklist: REQUIRED_DOCUMENTS.map(d => ({ ...d, confirmed: true })) });
  expect(result).toMatchObject({ assignedToId: null, assignedToName: null });
  expect(createNotificationsForRecipients).not.toHaveBeenCalled();
});

it('gives Resume Admin calls their own source and alerts every active TL to assign them', async () => {
  const input = { candidateName: 'Jordan Vale', contactPhone: '+1 555 010 4321' };
  await expect(createResumeAdminCallAction(input)).rejects.toThrow('Only Resume Admins');
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue({ ...senior, role: 'resume_admin' });
  await createResumeAdminCallAction(input);
  const data = db.createDocument.mock.calls[0][3];
  expect(resumeCallSource(data.leadId)).toBe('resume_admin');
  expect(parseResumeCallChat(data.chat)[0].contactPhone).toBe(input.contactPhone);
  expect(data).toMatchObject({ assignedToId: null, assignedToName: null });
  expect(createNotificationsForRecipients).toHaveBeenCalledTimes(1);
  expect(createNotificationsForRecipients).toHaveBeenCalledWith(expect.anything(), ['senior', 'tl'],
    expect.objectContaining({ candidateName: input.candidateName, targetType: 'call_request' }), expect.any(Map));
  // Inactive leads are skipped, and a failed lookup never fails the saved request.
  db.listDocuments.mockResolvedValueOnce({ documents: [senior, { ...tl, isActive: false }] });
  await createResumeAdminCallAction(input);
  expect((createNotificationsForRecipients as jest.Mock).mock.calls[1][1]).toEqual(['senior']);
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  db.listDocuments.mockRejectedValueOnce(new Error('offline'));
  await expect(createResumeAdminCallAction(input)).resolves.toHaveProperty('$id');
  log.mockRestore();
  await expect(assignCallRequestAction({ requestId: 'call', assignedToId: 'agent', previousOwnerId: null })).rejects.toThrow('Only Resume leads');
  expect(db.updateDocument).not.toHaveBeenCalled();
  const profile = await createResumeProfileAction({ candidateName: 'Jordan Vale', assignedToId: 'agent' });
  expect(profile.assignedToId).toBe('agent');
});

it('credits the caller separately from a different agent who creates the profile', async () => {
  const writer = { ...agent, $id: 'writer', name: 'Writer' };
  let savedCall = { ...call, status: 'not_called', assignedToId: 'already-assigned', chat: '[]' };
  db.getDocument.mockImplementation(async () => savedCall);
  db.updateDocument.mockImplementation(async (_, collection, _id, patch) => {
    if (collection === COLLECTIONS.CALL_REQUESTS) savedCall = { ...savedCall, ...patch };
    return savedCall;
  });
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValueOnce(agent).mockResolvedValueOnce(writer);
  await updateCallRequestStatusAction({ requestId: call.$id, status: 'call_done' });
  await createProfileFromCallRequestAction(call.$id);
  expect(parseResumeCallChat(savedCall.chat)[0]).toMatchObject({ senderId: agent.$id, body: 'Status changed to "Call done".' });
  expect(db.createDocument.mock.calls[0][3]).toMatchObject({ createdBy: writer.$id, assignedToId: writer.$id, callRequestId: call.$id });
});

it.each([senior, tl])('lets $role claim a new call and resolves legacy profiles in one batch', async actor => {
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue(actor);
  db.listDocuments.mockResolvedValueOnce({ documents: [call], total: 1 }).mockResolvedValueOnce({ documents: [{ $id: 'existing', callRequestId: 'call' }] });
  const result = await listCallRequestsAction('Sample', 'call_done', 'unassigned');
  expect(result.rows[0].resumeProfileId).toBe('existing');
  expect(db.listDocuments.mock.calls[0][2]).toEqual(expect.arrayContaining([Query.isNull('assignedToId'), Query.equal('status', 'call_done'), Query.contains('clientName', 'Sample')]));
  await assignCallRequestAction({ requestId: 'call', assignedToId: actor.$id, previousOwnerId: null });
  expect(db.updateDocument.mock.calls[0][3].assignedToId).toBe(actor.$id);
});

it('blocks a TL from taking a Senior TL call and detects stale ownership', async () => {
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue(tl);
  db.getDocument.mockResolvedValueOnce({ ...call, assignedToId: 'senior' });
  await expect(assignCallRequestAction({ requestId: 'call', assignedToId: 'tl', previousOwnerId: 'senior' })).rejects.toThrow('Senior TL');
  await expect(assignCallRequestAction({ requestId: 'call', assignedToId: 'tl', previousOwnerId: 'agent' })).rejects.toThrow('Refresh');
  expect(db.updateDocument).not.toHaveBeenCalled();
});

it('uses the same profile key and links the call from either creation path', async () => {
  const profile = await createResumeProfileAction({ candidateName: 'Example', callRequestId: 'call' });
  const quick = await createProfileFromCallRequestAction('call');
  expect(quick.$id).toEqual(profile.$id);
  expect(scheduleResumeDeadline).toHaveBeenCalledTimes(2);
  for (const [, , key, data] of db.createDocument.mock.calls) {
    expect(scheduleResumeDeadline).toHaveBeenCalledWith(key, data.stage, data.stageUpdatedAt);
  }
  expect(db.createDocument.mock.calls.map(call => call[3].stage)).toEqual(['Tenure making', 'Tenure making']);
  expect(db.updateDocument).toHaveBeenCalledTimes(2);
  expect(db.updateDocument.mock.calls[0].slice(1)).toEqual([COLLECTIONS.CALL_REQUESTS, 'call', { resumeProfileId: profile.$id }]);
});

it('requires every checklist document except explicitly inapplicable employment letters', async () => {
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue({ ...agent, department: 'sales' });
  const documentsChecklist = REQUIRED_DOCUMENTS.map(doc => ({
    key: doc.key, label: 'Untrusted label', confirmed: !doc.allowNotApplicable, notApplicable: doc.allowNotApplicable,
  }));
  const input = { leadId: 'lead', clientName: 'Sample', documentsChecklist };
  const passport = documentsChecklist.find(item => item.key === 'passport')!;
  await expect(createCallRequestAction({ ...input, documentsChecklist: documentsChecklist.filter(item => item !== passport) }))
    .rejects.toThrow('Passport');
  await expect(createCallRequestAction({ ...input, documentsChecklist: documentsChecklist.map(item =>
    item === passport ? { ...item, confirmed: false, notApplicable: true } : item) })).rejects.toThrow('Passport');
  expect(db.createDocument).not.toHaveBeenCalled();

  const saved = await createCallRequestAction(input);
  const checklist = JSON.parse(saved.documentsChecklist!);
  expect(checklist).toHaveLength(14);
  expect(checklist.find((item: any) => item.key === 'passport')).toEqual({ key: 'passport', label: 'Passport', confirmed: true });
  expect(checklist.find((item: any) => item.key === 'previous_experience_letters')).toMatchObject({ confirmed: false, notApplicable: true });
});

it.each(REQUIRED_DOCUMENTS)('rejects a request when $label has not been checked', async doc => {
  (getAuthenticatedUserDoc as jest.Mock).mockResolvedValue({ ...agent, department: 'sales' });
  const documentsChecklist = REQUIRED_DOCUMENTS.map(item => ({ key: item.key, label: item.label, confirmed: true }));
  const input = { leadId: 'lead', clientName: 'Sample', documentsChecklist };
  await expect(createCallRequestAction({
    ...input, documentsChecklist: documentsChecklist.filter(item => item.key !== doc.key),
  })).rejects.toThrow(doc.label);
  await expect(createCallRequestAction({
    ...input, documentsChecklist: documentsChecklist.map(item => item.key === doc.key ? { ...item, confirmed: false } : item),
  })).rejects.toThrow(doc.label);
  if (!doc.allowNotApplicable) {
    await expect(createCallRequestAction({
      ...input, documentsChecklist: documentsChecklist.map(item => item.key === doc.key ? { ...item, confirmed: false, notApplicable: true } : item),
    })).rejects.toThrow(doc.label);
  }
  expect(db.createDocument).not.toHaveBeenCalled();
  expect(createNotificationsForRecipients).not.toHaveBeenCalled();
});
