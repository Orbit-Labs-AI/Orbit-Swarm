import { randomUUID } from "node:crypto";

const missing = () => {
  const say = "there is no such continuation";
  return Object.assign(Error(say), { error: "missing", status: 404, say });
};

export function waits(authorize) {
  const live = new Map();

  function drop(job) {
    live.delete(job.id);
    clearTimeout(job.timer);
    job.controller.abort();
  }

  async function join(job, { progress, signal }) {
    const ended = Promise.withResolvers();
    const stop = () => ended.reject(signal.reason);
    signal.throwIfAborted();
    signal.addEventListener("abort", stop, { once: true });
    const cancelled = () => ended.reject(missing());
    job.controller.signal.addEventListener("abort", cancelled, { once: true });
    const timer = progress ? undefined : setTimeout(() => ended.resolve(null), 50000);
    try {
      const result = await Promise.race([job.done, ended.promise]);
      if (live.get(job.id) !== job || await authorize(job.call, signal) !== job.scope) throw missing();
      signal.throwIfAborted();
      if (!result) {
        job.offered = true;
        const continuation = job.id;
        return job.call.form?.json ? JSON.stringify({ done: false, continuation })
          : 'Still waiting. Call swarm with ' + JSON.stringify({ continuation }) + ' only.';
      }
      drop(job);
      if (result.error) throw result.error;
      return result.value;
    } catch (error) {
      if (!signal.aborted || !job.offered) drop(job);
      throw error;
    } finally {
      signal.removeEventListener("abort", stop);
      job.controller.signal.removeEventListener("abort", cancelled);
      clearTimeout(timer);
      job.joining = false;
    }
  }

  return {
    start(call, scope, options, run) {
      options.signal.throwIfAborted();
      if (!scope || !call.key) throw missing();
      const controller = new AbortController(), id = randomUUID();
      const done = Promise.resolve(run(controller.signal)).then(value => ({ value }), error => ({ error }));
      const job = { id, call, scope, done, controller, joining: true };
      const seconds = call.args.timeout;
      const ms = Math.min(2147483647, (Number.isFinite(seconds) && seconds > 0 ? seconds : 540) * 1000);
      job.timer = setTimeout(() => {
        if (job.joining) job.timer = setTimeout(() => drop(job), 5000);
        else drop(job);
      }, ms);
      live.set(id, job);
      return join(job, options);
    },
    async resume(id, options) {
      options.signal.throwIfAborted();
      const job = live.get(id);
      if (!job || job.joining || await authorize(job.call, options.signal) !== job.scope) throw missing();
      options.signal.throwIfAborted();
      if (job.joining || live.get(id) !== job) throw missing();
      job.joining = true;
      return join(job, options);
    },
    close() { for (const job of live.values()) drop(job); }
  };
}
