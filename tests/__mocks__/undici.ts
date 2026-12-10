/** Test stand-in for undici: tests never open real connections. */
export class Agent {
  constructor(public options: Record<string, unknown> = {}) {}
  close() { return Promise.resolve(); }
}
