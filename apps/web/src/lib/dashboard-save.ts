import type { Retry } from "./recovery";

type DashboardSave<Preview> = {
  key: string;
  confirmation?: string;
  preview?: Preview;
  policy: "retry" | "reload";
  write: (active: () => boolean) => Promise<void>;
  refresh?: () => Promise<void> | void;
  failure?: (error: unknown) => void;
};

// Keep the lock and dialog with the club, even if the initiating panel leaves.
// Each independent group has its own recovery owner so failures queue separately.
export function createDashboardSave<Preview = never>(
  beginWrite: () => () => void,
  recover: (error: unknown, retry?: Retry) => boolean,
  setPending: (key: string | null) => void,
  showPreview?: (preview: Preview | undefined) => void,
  showConfirmation?: (action: string | undefined) => void,
) {
  let mounted = false;
  let pending: string | null = null;
  const active = () => mounted;

  function run(job: DashboardSave<Preview>) {
    if (!mounted || pending !== null) {
      return;
    }
    pending = job.key;
    setPending(job.key);
    let saved = false;
    let running = false;
    let done = false;

    async function attempt() {
      if (!mounted || running || done) {
        return;
      }
      running = true;
      const endWrite = beginWrite();
      let waiting = false;
      try {
        // A preview is scoped to the attempt. The lock lasts through recovery.
        showPreview?.(job.preview);
        if (!saved) {
          // A blocked retry or a read after acknowledgement is not a pending write.
          showConfirmation?.(job.confirmation);
          try {
            await job.write(active);
            saved = true;
          } finally {
            if (mounted) {
              showConfirmation?.(undefined);
            }
          }
        }
        if (mounted) {
          await job.refresh?.();
        }
      } catch (error) {
        if (mounted) {
          // A confirmed change must never be resubmitted to retry a read.
          const retry = saved || job.policy === "retry" ? attempt : undefined;
          waiting = recover(error, retry);
          if (!waiting) {
            if (saved || !job.failure) {
              waiting = recover(
                new Error("Please reload to verify the saved data.", { cause: error }),
              );
            } else {
              job.failure(error);
            }
          }
        }
      } finally {
        running = false;
        endWrite();
        if (mounted) {
          showPreview?.(undefined);
        }
        if (!waiting) {
          done = true;
          pending = null;
          if (mounted) {
            setPending(null);
          }
        }
      }
    }
    return attempt();
  }

  return {
    mount: () => {
      mounted = true;
      return () => {
        mounted = false;
      };
    },
    busy: (key?: string) => (key === undefined ? pending !== null : pending === key),
    run,
  };
}
