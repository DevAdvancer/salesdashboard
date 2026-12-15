/** Count only credited registration receipts encountered in the report window. */
export function targetRegistrationCounter(readable: ReadonlySet<string>) {
  const closuresByUserId: Record<string, number> = Object.create(null);
  function recordRegistration(agentId: string) {
    if (readable.has(agentId)) closuresByUserId[agentId] = (closuresByUserId[agentId] ?? 0) + 1;
  }
  return { closuresByUserId, recordRegistration };
}
