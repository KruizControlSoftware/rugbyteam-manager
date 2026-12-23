import { Circle, CircleCheck, LoaderCircle, Trophy } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";

const stages = [
  { key: "team", label: "Preparing your team" },
  { key: "championship", label: "Entering the championship" },
  { key: "dashboard", label: "Opening the Manager Dashboard" },
] as const;

export type TeamSetupStage = (typeof stages)[number]["key"];

export function TeamSetupDialog({ stage }: { stage: TeamSetupStage }) {
  const current = stages.findIndex((step) => step.key === stage);
  return (
    <Dialog open>
      <DialogContent
        showCloseButton={false}
        className="max-h-[90dvh] gap-0 overflow-y-auto rounded-xl border-slate-600/70 bg-slate-950/95 p-0 text-slate-100 shadow-2xl backdrop-blur-md motion-reduce:animate-none sm:max-w-md"
        onEscapeKeyDown={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <div
          className="championship-banner flex h-24 items-end justify-center sm:h-28"
          aria-hidden="true"
        >
          <div className="grid size-14 place-items-center rounded-full border border-amber-300/50 bg-slate-950/90 text-amber-300 shadow-lg">
            <Trophy className="size-7" />
          </div>
        </div>
        <div className="px-5 pt-3 pb-6 sm:px-7">
          <DialogTitle className="text-center text-xl font-bold">
            Your first championship
          </DialogTitle>
          <DialogDescription className="mt-2 text-center leading-relaxed text-slate-300">
            This may take a little time. Please keep this window open and avoid refreshing so we can
            finish setting up your team. Thank you for your patience.
          </DialogDescription>
          <ol className="mt-5 space-y-3 border-t border-slate-700/80 pt-4 text-sm">
            {stages.map(({ key, label }, index) => (
              <li
                key={key}
                aria-current={index === current ? "step" : undefined}
                className="flex items-center gap-3 text-slate-400 aria-[current=step]:font-semibold aria-[current=step]:text-sky-300"
              >
                {index < current ? (
                  <CircleCheck aria-hidden="true" className="size-5 shrink-0 text-emerald-400" />
                ) : index === current ? (
                  <LoaderCircle
                    aria-hidden="true"
                    className="size-5 shrink-0 motion-safe:animate-spin"
                  />
                ) : (
                  <Circle aria-hidden="true" className="size-5 shrink-0 text-slate-600" />
                )}
                {label}
              </li>
            ))}
          </ol>
          <span role="status" className="sr-only">
            {stages[current].label}
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
