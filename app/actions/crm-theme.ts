'use server';

import { updateTag } from 'next/cache';
import { COLLECTIONS, DATABASE_ID } from '@/lib/constants/appwrite';
import { createAdminClient } from '@/lib/server/appwrite';
import { getAuthenticatedUserDoc } from '@/lib/server/current-user';
import { THEME_ID, THEME_SCOPE } from '@/lib/server/crm-theme';
import { logAction } from '@/lib/services/audit-service';

export async function saveCrmTheme(theme: 'classic' | 'christmas') {
  const actor = await getAuthenticatedUserDoc();
  if (actor.role !== 'admin' || !actor.isActive) throw new Error('Admin access required.');
  if (theme !== 'classic' && theme !== 'christmas') throw new Error('Invalid theme.');

  const { databases } = await createAdminClient();
  await databases.upsertDocument({
    databaseId: DATABASE_ID, collectionId: COLLECTIONS.BETA_FEATURE_ACCESS,
    documentId: THEME_ID, permissions: [],
    data: { feature: THEME_ID, userId: THEME_SCOPE, enabled: theme === 'christmas' },
  });
  updateTag(THEME_ID);
  await logAction({ action: 'SETTINGS_UPDATE', actorId: actor.$id, actorName: actor.name,
    targetType: 'crm-theme', targetId: THEME_ID, metadata: { theme } });
}
