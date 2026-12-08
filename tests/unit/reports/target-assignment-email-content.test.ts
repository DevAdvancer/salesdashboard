/** @jest-environment node */
import { listPersonTargets, sendPersonTargetEmail } from '@/lib/server/target-assignment-email';

const mockSend = jest.fn();
const mockBounds = jest.fn();
const mockList = jest.fn();
jest.mock('@/lib/server/email-service', () => ({ sendNotificationEmail: (...args: unknown[]) => mockSend(...args) }));
jest.mock('@/lib/server/reporting-calendar', () => ({ readTargetMonthBound: () => mockBounds() }));
jest.mock('@/lib/server/appwrite-pagination', () => ({ listAllDocuments: (input: { collectionId: string }) => mockList(input.collectionId) }));
jest.mock('node-appwrite', () => ({ Query: { between: jest.fn(), orderAsc: jest.fn(), equal: jest.fn(), select: jest.fn(), limit: jest.fn() } }));

describe('one-by-one personal target emails', () => {
  const users = [
    { $id: 'tl', name: 'Tina', email: 'tina@example.com', department: 'sales' },
    { $id: 'a', name: 'Ann', email: 'ann@example.com' }, { $id: 'b', name: 'Bob', email: 'bob@example.com', isActive: false },
  ];
  const target = { $id: 't1', teamLeadId: 'tl', monthKey: '2026-12', totalAmount: 6000 };
  const databases = { listDocuments: jest.fn(), getDocument: jest.fn() };
  beforeEach(() => {
    jest.clearAllMocks();
    databases.listDocuments.mockResolvedValue({ documents: users });
    databases.getDocument.mockResolvedValue(target);
    mockBounds.mockResolvedValue(null);
    mockSend.mockResolvedValue({ messageId: 'x' });
    mockList.mockImplementation(async (collection: string) => collection === 'monthly_targets'
      ? [target] : [{ agentId: 'a', amount: 3000 }, { agentId: 'b', amount: 1000 }, { agentId: 'tl', amount: 500 }]);
  });

  test('lists each active person once, with the team lead holding personal plus unsplit', async () => {
    const people = await listPersonTargets(databases as never, '2026-12');
    expect(people.map(p => [p.userId, p.amount, p.isTeamLead])).toEqual([['tl', 2000, true], ['a', 3000, false]]);
    expect(people[0].note).toBe('$500 personal + $1,500 not split yet');
  });

  test('sends one person only their own target, with no CC', async () => {
    await expect(sendPersonTargetEmail(databases as never, { monthKey: '2026-12', targetId: 't1', userId: 'a' })).resolves.toBe(true);
    expect(mockSend).toHaveBeenCalledTimes(1);
    const mail = mockSend.mock.calls[0][0];
    expect(mail).toEqual({ to: 'ann@example.com', subject: 'SALES-US Target Report December 2026 - Ann', html: expect.any(String), text: expect.any(String) });
    expect(mail.text).toContain('$3,000');
    expect(mail.text).not.toContain('Tina (Team Lead)');
  });

  test('refuses a person without a target or a target from another month', async () => {
    await expect(sendPersonTargetEmail(databases as never, { monthKey: '2026-12', targetId: 't1', userId: 'b' })).rejects.toThrow('no longer has a target');
    await expect(sendPersonTargetEmail(databases as never, { monthKey: '2026-11', targetId: 't1', userId: 'a' })).rejects.toThrow('different month');
    expect(mockSend).not.toHaveBeenCalled();
  });
});
