import dotenv from 'dotenv';
import { Client, Databases } from 'node-appwrite';

dotenv.config({ path: ['.env.local', '.env'], quiet: true });
const DATABASE_ID = process.env.NEXT_PUBLIC_APPWRITE_DATABASE_ID || 'crm-database-1';
const USERS_COLLECTION_ID = process.env.NEXT_PUBLIC_APPWRITE_USERS_COLLECTION_ID || 'users';

async function main() {
  const { NEXT_PUBLIC_APPWRITE_ENDPOINT, NEXT_PUBLIC_APPWRITE_PROJECT_ID, APPWRITE_API_KEY } = process.env;
  if (!NEXT_PUBLIC_APPWRITE_ENDPOINT || !NEXT_PUBLIC_APPWRITE_PROJECT_ID || !APPWRITE_API_KEY) {
    throw new Error('Appwrite credentials are missing.');
  }
  const database = new Databases(new Client().setEndpoint(NEXT_PUBLIC_APPWRITE_ENDPOINT)
    .setProject(NEXT_PUBLIC_APPWRITE_PROJECT_ID).setKey(APPWRITE_API_KEY));
  const role = await database.getAttribute(DATABASE_ID, USERS_COLLECTION_ID, 'role');
  if (!('elements' in role)) {
    if (role.type === 'string' || role.type === 'varchar') {
      console.log('users.role is a string. No schema change is required.');
      return;
    }
    throw new Error(`Unexpected users.role attribute type: ${role.type}`);
  }
  if (role.elements.includes('resume_admin')) {
    console.log('users.role already accepts resume_admin.');
    return;
  }
  const elements = [...role.elements, 'resume_admin'];
  console.log(JSON.stringify({ attribute: 'users.role', before: role.elements, after: elements }, null, 2));
  if (process.argv.includes('--apply')) {
    await database.updateEnumAttribute(DATABASE_ID, USERS_COLLECTION_ID, 'role', elements, role.required, role.default);
    console.log('Requested users.role enum update.');
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
