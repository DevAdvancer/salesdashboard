/** Count credited registrations and Non-Upfront cycles encountered in the report window. */
export function targetClosureCounter(readable: ReadonlySet<string>) {
  const closuresByUserId: Record<string, number> = Object.create(null);
  function recordClosure(agentId: string) {
    if (readable.has(agentId)) closuresByUserId[agentId] = (closuresByUserId[agentId] ?? 0) + 1;
  }
  return { closuresByUserId, recordClosure };
}
