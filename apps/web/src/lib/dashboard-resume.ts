// Coalesce Safari's focus, pageshow and visibility events. A later departure,
// navigation or write invalidates outstanding work, including failed reads.
export function watchDashboardResume<T>(
  read: () => Promise<T>,
  apply: (data: T) => void,
  failure: (error: unknown, retry: () => Promise<void>) => void,
  writeVersion: () => number | null,
  blocked: () => boolean,
) {
  let generation = 0;
  let disposed = false;
  let timer: number | undefined;
  async function check(retry = false) {
    const version = writeVersion();
    if (disposed || document.hidden || version === null || (!retry && blocked())) {
      return;
    }
    const current = ++generation;
    const valid = () =>
      current === generation &&
      !document.hidden &&
      version === writeVersion() &&
      (retry || !blocked());
    try {
      const data = await read();
      if (valid()) {
        apply(data);
      }
    } catch (error) {
      if (valid()) {
        failure(error, () => check(true));
      }
    }
  }
  function cancel() {
    generation++;
    window.clearTimeout(timer);
  }
  function resume() {
    if (!document.hidden && blocked()) {
      return;
    }
    cancel();
    if (!document.hidden) {
      timer = window.setTimeout(() => void check(), 120);
    }
  }
  window.addEventListener("focus", resume);
  window.addEventListener("pageshow", resume);
  window.addEventListener("pagehide", cancel);
  document.addEventListener("visibilitychange", resume);
  return () => {
    disposed = true;
    cancel();
    window.removeEventListener("focus", resume);
    window.removeEventListener("pageshow", resume);
    window.removeEventListener("pagehide", cancel);
    document.removeEventListener("visibilitychange", resume);
  };
}
