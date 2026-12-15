/** @jest-environment node */
import { Databases } from 'node-appwrite';
import { ServerAppwriteClient } from '@/lib/server/appwrite-client';

// Exercise the installed SDK parser and model defaults without contacting Appwrite.
jest.mock('undici', () => ({
  Agent: class {},
  fetch: async (url: string) => new Response(String(url).endsWith('/empty') ? '{}' :
    '{"$id":"lead","$sequence":"2491","data":"{}","history":"[]","nested":[{}],"large":9007199254740993}',
    { headers: { 'Content-Type': 'application/json' } }),
}));

it('returns plain lead documents and empty JSON responses through the Appwrite SDK', async () => {
  const endpoint = 'https://appwrite.example';
  const client = new ServerAppwriteClient().setEndpoint(endpoint);
  const lead = await new Databases(client).getDocument({
    databaseId: 'db', collectionId: 'leads', documentId: 'lead',
  });
  const empty = await client.call('get', new URL('/empty', endpoint));
  expect(lead).toMatchObject({ $sequence: '2491', data: '{}', history: '[]', large: BigInt('9007199254740993') });
  expect(empty).toEqual({});
  for (const record of [lead, empty, lead.nested[0]]) {
    expect(Object.hasOwn(record, 'toString')).toBe(false);
    // structuredClone can return objects from a different Jest realm.
    expect(Object.getPrototypeOf(record)?.constructor?.name).toBe('Object');
  }
});
