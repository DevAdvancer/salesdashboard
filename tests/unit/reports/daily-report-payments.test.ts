/** @jest-environment node */
import { buildDailyReport } from '@/lib/server/daily-report';
import { COLLECTIONS } from '@/lib/constants/appwrite';

test('daily email separates registrations from later collections and counts mirrored receipts once', async () => {
  const day = '2026-12-15';
  const createdAt = '2026-12-16T02:00:00Z'; // Still Dec 15 in New York
  const lead = { $id: 'lead', ownerId: 'agent', status: 'Won', closedAt: createdAt, data: '{"company":"Vizva INC","leadAmount":1000}' };
  const docs = {
    [COLLECTIONS.LEADS]: [lead],
    [COLLECTIONS.USERS]: [{ $id: 'agent', name: 'Sales & Support' }],
    [COLLECTIONS.CLIENT_PAYMENTS]: [{
      $id: 'cycle', leadId: 'lead', createdAt,
      paymentPlan: JSON.stringify({ paymentType: 'registration', upfrontAmount: 999 }),
      updates: JSON.stringify([
        { status: 'fully_paid', amount: 333, paymentDate: '2026-12-16', createdAt },
        { status: 'fully_paid', amount: 75, sourceFollowupId: 'paid', createdAt },
        { status: 'fully_paid', amount: 100, createdAt },
        { status: 'fully_paid', amount: 199, createdAt },
      ]),
    }],
    [COLLECTIONS.PREVIOUS_FOLLOWUPS_PAYMENTS]: [
      { $id: 'paid', leadId: 'lead', date: day, status: 'paid', amount: 75 },
      { $id: 'reg', leadId: 'manual_followup:1', company: 'Vizva INC', createdById: 'agent', date: day, status: 'registration', amount: 50 },
    ],
    [COLLECTIONS.TECHNICAL_PAYMENTS]: [{ amount: 25 }],
  };
  const databases = { listDocuments: async (_id: string, collection: string) => ({ documents: docs[collection] }) };
  const { html } = await buildDailyReport(databases as any, day);
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  expect(text).toContain('Sales &amp; Support 1 / 1 2 · $249 $175');
  expect(text).toContain('Grand total 1 $1,000 2 · $249 $100 $75 $626');
  expect(text).toContain('Total Revenue (excluding registrations) $200');
  expect(text).not.toContain('$999');
});
