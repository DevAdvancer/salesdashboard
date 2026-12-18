import fc from 'fast-check';
import { saveCrmTheme } from '@/app/actions/crm-theme';
import { getCrmTheme, THEME_ID, THEME_SCOPE } from '@/lib/server/crm-theme';
import { getAuthenticatedUserDoc } from '@/lib/server/current-user';
import { createAdminClient } from '@/lib/server/appwrite';
import { updateTag } from 'next/cache';

jest.mock('next/cache', () => ({ unstable_cache: (fn: any) => fn, updateTag: jest.fn() }));
jest.mock('@/lib/server/current-user', () => ({ getAuthenticatedUserDoc: jest.fn() }));
jest.mock('@/lib/server/appwrite', () => ({ createAdminClient: jest.fn() }));
jest.mock('@/lib/services/audit-service', () => ({ logAction: jest.fn() }));

const upsertDocument = jest.fn();
const getDocument = jest.fn();
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(createAdminClient).mockResolvedValue({ databases: { upsertDocument, uncachedReads: { getDocument } } } as any);
});

it('only active admins can change the workspace theme in either department', async () => {
  await fc.assert(fc.asyncProperty(
    fc.constantFrom('admin', 'developer', 'operations', 'monitor', 'agent', 'team_lead', 'senior_tl', 'lead_generation', 'compliance'),
    fc.constantFrom('sales', 'resume'), fc.boolean(), fc.constantFrom('classic' as const, 'christmas' as const),
    async (role, department, isActive, theme) => {
      jest.clearAllMocks();
      jest.mocked(getAuthenticatedUserDoc).mockResolvedValue({ role, department, isActive } as any);
      if (role === 'admin' && isActive) {
        await saveCrmTheme(theme);
        expect(upsertDocument).toHaveBeenCalledWith(expect.objectContaining({
          documentId: THEME_ID, data: { feature: THEME_ID, userId: THEME_SCOPE, enabled: theme === 'christmas' },
        }));
        expect(updateTag).toHaveBeenCalledWith(THEME_ID);
      } else {
        await expect(saveCrmTheme(theme)).rejects.toThrow();
        expect(upsertDocument).not.toHaveBeenCalled();
        expect(updateTag).not.toHaveBeenCalled();
      }
    }));
});

it('rejects invalid values before writing', async () => {
  jest.mocked(getAuthenticatedUserDoc).mockResolvedValue({ role: 'admin', isActive: true } as any);
  await expect(saveCrmTheme('other' as any)).rejects.toThrow();
  expect(upsertDocument).not.toHaveBeenCalled();
});

it('uses Classic for missing, unavailable, or unrelated flags', async () => {
  getDocument.mockRejectedValueOnce({ code: 404 }).mockRejectedValueOnce({ code: 500 })
    .mockResolvedValueOnce({ enabled: true })
    .mockResolvedValueOnce({ feature: THEME_ID, userId: THEME_SCOPE, enabled: true });
  for (const theme of ['classic', 'classic', 'classic', 'christmas']) {
    expect(await getCrmTheme()).toBe(theme);
  }
});
