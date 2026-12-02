import { COLLECTIONS } from '@/lib/constants/appwrite';
import { upsertMonthlyTeamTargetAction, replaceMonthlyTargetAssignmentsAction } from '@/app/actions/monthly-targets';

const mockEmail = jest.fn();
const mockExisting = jest.fn();
const mockAssignments = jest.fn();
const mockWrite = jest.fn();
const mockTarget = jest.fn();
jest.mock('node-appwrite', () => ({ ID: { unique: () => 'new' }, Query: {
  equal: jest.fn(), limit: jest.fn(),
} }));
const tl = { $id: 'tl', name: 'Team Lead', email: 'tl@example.com', role: 'team_lead', department: 'sales' };
const agent = { $id: 'agent', name: 'Agent', email: 'agent@example.com', role: 'agent', department: 'sales' };
jest.mock('@/lib/server/target-assignment-email', () => ({ sendTargetAssignmentEmail: (...args: unknown[]) => mockEmail(...args) }));
jest.mock('@/lib/server/current-user', () => ({ assertAuthenticatedUserId: async () => undefined }));
jest.mock('@/lib/services/user-service', () => ({
  getUserByIdOrNull: async () => tl, getAgentsByTeamLead: async () => [agent],
}));
jest.mock('@/lib/server/appwrite-pagination', () => ({ listAllDocuments: () => mockAssignments() }));
jest.mock('@/lib/server/appwrite', () => ({ createAdminClient: async () => ({ databases: {
  getDocument: async (_db: string, collection: string) => collection === COLLECTIONS.USERS
    ? { $id: 'admin', name: 'Admin', role: 'admin' }
    : mockTarget(),
  listDocuments: async () => ({ documents: mockExisting() }),
  updateDocument: (...args: unknown[]) => mockWrite(...args),
  createDocument: (...args: unknown[]) => mockWrite(...args),
  deleteDocument: jest.fn(),
} }) }));

beforeEach(() => {
  jest.clearAllMocks();
  mockExisting.mockReturnValue([]);
  mockAssignments.mockResolvedValue([]);
  mockTarget.mockReturnValue({ $id: "target", teamLeadId: "tl", monthKey: "2026-11" });
  mockWrite.mockImplementation(async (_db, _col, id, payload) => ({ $id: id, ...payload }));
});

const targetStamp = () => mockWrite.mock.calls.find(([, collection, , payload]) =>
  collection === COLLECTIONS.MONTHLY_TARGETS && payload && 'updatedAt' in payload && !('totalAmount' in payload));

test('saving a team target sends no email now and stamps updatedAt only when it changed', async () => {
  const input = { actorId: 'admin', teamLeadId: 'tl', monthKey: '2026-11', totalAmount: 5000 };
  await upsertMonthlyTeamTargetAction(input);
  expect(mockEmail).not.toHaveBeenCalled();
  const created = mockWrite.mock.calls.at(-1)![3];
  expect(created.updatedAt).toEqual(expect.any(String));
  mockWrite.mockClear();
  mockExisting.mockReturnValue([{ $id: 'target', totalAmount: 5000, updatedAt: '2026-11-01T10:00:00.000Z', updatedById: 'admin', updatedByName: 'Admin' }]);
  await upsertMonthlyTeamTargetAction(input);
  expect(mockWrite.mock.calls.at(-1)![3]).toMatchObject({ updatedAt: '2026-11-01T10:00:00.000Z' });
});

test('a changed split stamps the team target for the next-morning email and sends nothing now', async () => {
  mockAssignments.mockResolvedValue([{ $id: 'old', agentId: 'agent', amount: 100 }]);
  await replaceMonthlyTargetAssignmentsAction({ actorId: 'admin', monthlyTargetId: 'target', assignments: [
    { agentId: 'agent', amount: 150 }, { agentId: 'tl', amount: 200 },
  ] });
  expect(mockEmail).not.toHaveBeenCalled();
  expect(targetStamp()).toEqual([expect.anything(), COLLECTIONS.MONTHLY_TARGETS, 'target',
    expect.objectContaining({ updatedAt: expect.any(String), updatedById: 'admin' })]);
});

test('removing a split also counts as a change, but an identical save does not', async () => {
  mockAssignments.mockResolvedValue([{ $id: 'old', agentId: 'agent', amount: 100 }, { $id: 'removed', agentId: 'tl', amount: 50 }]);
  await replaceMonthlyTargetAssignmentsAction({ actorId: 'admin', monthlyTargetId: 'target', assignments: [{ agentId: 'agent', amount: 100 }] });
  expect(targetStamp()).toBeDefined();
  mockWrite.mockClear();
  mockAssignments.mockResolvedValue([{ $id: 'old', agentId: 'agent', amount: 100 }]);
  await replaceMonthlyTargetAssignmentsAction({ actorId: 'admin', monthlyTargetId: 'target', assignments: [{ agentId: 'agent', amount: 100 }] });
  expect(targetStamp()).toBeUndefined();
  expect(mockEmail).not.toHaveBeenCalled();
});

test('changing a team target to closures starts a fresh split and schedules the email', async () => {
  mockExisting.mockReturnValue([{ $id: 'target', totalAmount: 10 }]);
  await upsertMonthlyTeamTargetAction({
    actorId: 'admin', teamLeadId: 'tl', monthKey: '2026-11', totalAmount: 10, metric: 'closures',
  });

  expect(mockWrite).toHaveBeenCalledWith(expect.anything(), COLLECTIONS.MONTHLY_TARGETS, 'target',
    expect.objectContaining({ metric: 'closures', assignmentGroupId: 'new', totalAmount: 10, updatedAt: expect.any(String) }));
  expect(mockEmail).not.toHaveBeenCalled();
});

test('only a whole-number split for the current assignment group can be saved', async () => {
  mockTarget.mockReturnValue({
    $id: 'target', teamLeadId: 'tl', monthKey: '2026-11',
    metric: 'closures', assignmentGroupId: 'current', totalAmount: 10,
  });
  const input = { actorId: 'admin', monthlyTargetId: 'target', assignments: [{ agentId: 'agent', amount: 3 }] };
  await expect(replaceMonthlyTargetAssignmentsAction({ ...input, assignmentGroupId: 'older' })).rejects.toThrow('target type changed');
  await expect(replaceMonthlyTargetAssignmentsAction({
    ...input, assignmentGroupId: 'current', assignments: [{ agentId: 'agent', amount: 1.5 }],
  })).rejects.toThrow('whole number');
  expect(mockWrite).not.toHaveBeenCalled();

  const result = await replaceMonthlyTargetAssignmentsAction({ ...input, assignmentGroupId: 'current' });
  expect(mockWrite).toHaveBeenCalledWith(expect.anything(), COLLECTIONS.MONTHLY_TARGET_ASSIGNMENTS, 'new',
    expect.objectContaining({ monthlyTargetId: 'current', amount: 3 }));
  expect(result[0].monthlyTargetId).toBe('target');
  expect(mockEmail).not.toHaveBeenCalled();
});
