import { createHash } from 'node:crypto';
import { Query, type Databases } from 'node-appwrite';
import { COLLECTIONS, DATABASE_ID } from '@/lib/constants/appwrite';

// The form and quick-create path must contend for the same document ID if
// two people submit a profile for the same call simultaneously.
export function callProfileId(callId: string) {
  return 'call_' + createHash('sha256').update(callId).digest('hex').slice(0, 30);
}

export async function findCallProfile(db: Pick<Databases, 'listDocuments'>, callId: string) {
  const result = await db.listDocuments(DATABASE_ID, COLLECTIONS.RESUME_PROFILES, [
    Query.equal('callRequestId', callId), Query.select(['$id']), Query.limit(1),
  ]);
  return result.documents[0]?.$id;
}

export async function linkCallProfile(db: Databases, callId: string, profileId: string | null) {
  try {
    await db.updateDocument(DATABASE_ID, COLLECTIONS.CALL_REQUESTS, callId, { resumeProfileId: profileId });
  } catch {
    // The profile already committed. The Calls page also resolves missing links
    // from callRequestId so a failed secondary write must not cause a retry.
    console.error('Could not update the call profile link', { callId });
  }
}
