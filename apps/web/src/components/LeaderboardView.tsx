import { ViewTitle } from "./ui/view-title";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ArchivedSeasonItem, SeasonMatchItem } from "@/components/SeasonScheduleView";
import { SeasonScheduleView } from "@/components/SeasonScheduleView";
import { GlobalRankingView } from "@/components/GlobalRankingView";
import { RecentMatchesView } from "@/components/RecentMatchesView";

interface LeaderboardViewProps {
  tab: string;
  setTab: (tab: string) => void;
  myTeamId: string;
  currentDivision: number;
  seasonMonth: string;
  matches: ReadonlyArray<SeasonMatchItem>;
  archives: ReadonlyArray<ArchivedSeasonItem>;
  onMatchesLoaded?: (matches: ReadonlyArray<SeasonMatchItem>) => void;
  matchEventVersion?: number;
  completedId?: string;
}

export function LeaderboardView({ tab, setTab, ...props }: LeaderboardViewProps) {
  return (
    <section>
      <ViewTitle description="Standings, global rankings, and match results.">
        Leaderboard
      </ViewTitle>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="Leaderboard">
          <TabsTrigger value="standings">Standings</TabsTrigger>
          <TabsTrigger value="ranking">Ranking</TabsTrigger>
          <TabsTrigger value="recent-matches">Recent matches</TabsTrigger>
        </TabsList>
        <TabsContent value="standings">
          <SeasonScheduleView {...props} displayMode="leaderboard" />
        </TabsContent>
        <TabsContent
          value="ranking"
          className="rounded-xl border border-slate-800 bg-card p-4 text-slate-100 sm:p-6"
        >
          <GlobalRankingView completedId={props.completedId} />
        </TabsContent>
        <TabsContent
          value="recent-matches"
          className="rounded-xl border border-slate-800 bg-card p-4 text-slate-100 sm:p-6"
        >
          <RecentMatchesView
            key={props.myTeamId}
            managerProfileId={props.myTeamId}
            matchEventVersion={props.matchEventVersion}
          />
        </TabsContent>
      </Tabs>
    </section>
  );
}
