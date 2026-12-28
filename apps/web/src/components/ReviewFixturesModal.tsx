import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ArchivedSeasonItem, SeasonMatchItem } from "@/components/SeasonScheduleView";
import { SeasonScheduleView } from "@/components/SeasonScheduleView";

interface ReviewFixturesModalProps {
  managerProfileId: string;
  currentDivision: number;
  seasonMonth: string;
  preferredMatchTimeGmt: string;
  pendingPreferredMatchTimeGmt?: string | null;
  preferredMatchTimeEffectiveDateGmt?: string | null;
  matches: ReadonlyArray<SeasonMatchItem>;
  archives: ReadonlyArray<ArchivedSeasonItem>;
  onMatchesLoaded: (matches: ReadonlyArray<SeasonMatchItem>) => void;
  onRefresh: () => Promise<void> | void;
  onClose: () => void;
}

export function ReviewFixturesModal({
  managerProfileId,
  currentDivision,
  seasonMonth,
  preferredMatchTimeGmt,
  pendingPreferredMatchTimeGmt,
  preferredMatchTimeEffectiveDateGmt,
  matches,
  archives,
  onMatchesLoaded,
  onRefresh,
  onClose,
}: ReviewFixturesModalProps) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[94dvh] w-[calc(100%-1rem)] max-w-7xl overflow-y-auto border-slate-700 bg-slate-950 text-slate-100 sm:w-[calc(100%-2rem)]">
        <DialogHeader className="pr-8 text-left">
          <DialogTitle className="text-xl sm:text-2xl">Review Fixtures</DialogTitle>
        </DialogHeader>
        <SeasonScheduleView
          displayMode="schedule"
          myTeamId={managerProfileId}
          currentDivision={currentDivision}
          seasonMonth={seasonMonth}
          preferredMatchTimeGmt={preferredMatchTimeGmt}
          pendingPreferredMatchTimeGmt={pendingPreferredMatchTimeGmt}
          preferredMatchTimeEffectiveDateGmt={preferredMatchTimeEffectiveDateGmt}
          showKickoffTimeControl={false}
          matches={matches}
          archives={archives}
          onRefresh={onRefresh}
          onMatchesLoaded={onMatchesLoaded}
        />
        <DialogFooter className="sticky bottom-0 z-10 border-t border-slate-800 bg-slate-950 pt-3">
          <Button
            aria-description="Close the fixture review. You can view your fixtures again at any time in Schedule."
            className="min-h-11"
            onClick={onClose}
          >
            Close Review
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
