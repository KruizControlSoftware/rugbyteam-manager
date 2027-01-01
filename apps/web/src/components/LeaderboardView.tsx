import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ArchivedSeasonItem, SeasonMatchItem } from "@/components/SeasonScheduleView";
import { SeasonScheduleView } from "@/components/SeasonScheduleView";
import { useEffect } from "react";
import { CriticalNotice } from "@/components/ui/notice";
import { GlobalRankingView, useGlobalRanking } from "@/components/GlobalRankingView";
import { PreviousResults } from "@/components/PreviousResults";
import type { ResultsState } from "./DashboardResults";

interface LeaderboardViewProps {
  resultsState?: ResultsState;
  myAvatarUrl?: string;
  tab: string;
  setTab: (tab: string) => void;
  myTeamId: string;
  currentDivision: number;
  seasonMonth: string;
  matches: ReadonlyArray<SeasonMatchItem>;
  archives: ReadonlyArray<ArchivedSeasonItem>;
  onMatchesLoaded?: (matches: ReadonlyArray<SeasonMatchItem>) => void;
  completedId?: string;
}

export function LeaderboardView({ tab, setTab, ...props }: LeaderboardViewProps) {
  const ranking = useGlobalRanking(props.completedId);
  const showRanking = ranking.multipleTeams;
  const reset = tab === "ranking" && !showRanking && !ranking.loading;
  useEffect(() => {
    if (reset) {
      setTab("results");
    }
  }, [reset, setTab]);
  return (
    <section>
      {!showRanking && ranking.error && <CriticalNotice message={ranking.error} />}
      <Tabs value={reset ? "results" : tab} onValueChange={setTab}>
        <TabsList aria-label="Leaderboard">
          <TabsTrigger
            aria-description="View your club’s match results for this season and the previous two seasons."
            value="results"
          >
            Results
          </TabsTrigger>
          <TabsTrigger
            aria-description="See where your club stands in its Championship division or review the final standings from the past two seasons."
            value="standings"
          >
            Standings
          </TabsTrigger>
          {showRanking && (
            <TabsTrigger aria-description="See where your club ranks globally." value="ranking">
              Ranking
            </TabsTrigger>
          )}
        </TabsList>
        <TabsContent value="standings">
          <SeasonScheduleView {...props} displayMode="leaderboard" />
        </TabsContent>
        <TabsContent value="ranking" className="rounded-xl bg-card p-4 text-slate-100 sm:p-6">
          <GlobalRankingView ranking={ranking} />
        </TabsContent>
        <TabsContent
          value="results"
          className="rounded-xl border border-slate-800 bg-card p-4 text-slate-100 sm:p-6"
        >
          <PreviousResults key={props.seasonMonth} {...props} />
        </TabsContent>
      </Tabs>
    </section>
  );
}
