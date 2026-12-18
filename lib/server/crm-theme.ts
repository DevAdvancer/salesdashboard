import { unstable_cache } from 'next/cache';
import { COLLECTIONS, DATABASE_ID } from '@/lib/constants/appwrite';
import { createAdminClient } from '@/lib/server/appwrite';

// Reserved global feature flag. Never used as a per-user permission.
export const THEME_ID = 'crm_christmas';
export const THEME_SCOPE = '__workspace__';

const readTheme = unstable_cache(async () => {
  const { databases } = await createAdminClient();
  try {
    // Only Next caches this value, so another instance cannot refill the
    // tag with a stale in-process document immediately after an admin save.
    const flag = await databases.uncachedReads.getDocument(
      DATABASE_ID, COLLECTIONS.BETA_FEATURE_ACCESS, THEME_ID,
    );
    return flag.feature === THEME_ID && flag.userId === THEME_SCOPE && flag.enabled === true;
  } catch (error) {
    if ((error as { code?: number })?.code === 404) return false;
    throw error;
  }
}, [THEME_ID, process.env.NEXT_PUBLIC_APPWRITE_PROJECT_ID ?? '', DATABASE_ID, COLLECTIONS.BETA_FEATURE_ACCESS],
{ tags: [THEME_ID], revalidate: false });

export async function getCrmTheme() {
  try {
    return await readTheme() ? 'christmas' : 'classic';
  } catch {
    // A temporary failure must neither block sign-in nor cache a false value.
    return 'classic';
  }
}
