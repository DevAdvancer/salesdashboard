/** Test stand-in for web-push 4 (ES-module only). Tests never send real pushes. */
export class WebPushError extends Error {
  constructor(message: string, public statusCode?: number) { super(message); }
}
export function setVapidDetails() {}
export async function sendNotification() { return { statusCode: 201 }; }
export function generateVAPIDKeys() { return { publicKey: 'test-public-key', privateKey: 'test-private-key' }; }
