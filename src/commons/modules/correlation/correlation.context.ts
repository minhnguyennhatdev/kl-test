import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * What every log line emitted while handling a request should carry, without any
 * of them being passed a logger that knows it. The alternative is threading a
 * correlation id through every service signature down to the repository, which
 * is noise in the domain and forgotten exactly where it matters.
 */
export interface RequestContext {
  correlationId: string;
  dealershipId?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithContext<T>(context: RequestContext, work: () => T): T {
  return storage.run(context, work);
}

export function currentContext(): RequestContext | undefined {
  return storage.getStore();
}
