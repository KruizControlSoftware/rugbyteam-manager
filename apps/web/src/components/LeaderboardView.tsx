import { useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ArchivedSeasonItem, SeasonMatchItem } from "@/components/SeasonScheduleView";
import { SeasonScheduleView } from "@/components/SeasonScheduleView";
import { GlobalRankingView } from "@/components/GlobalRankingView";
import { RecentMatchesView } from "@/components/RecentMatchesView";

interface LeaderboardViewProps {
  myTeamId: string;
  currentLeagueLevel: number;
  seasonMonth: string;
  preferredMatchTimeGmt: string;
  matches: ReadonlyArray<SeasonMatchItem>;
  archives: ReadonlyArray<ArchivedSeasonItem>;
  onMatchesLoaded?: (matches: ReadonlyArray<SeasonMatchItem>) => void;
  onRefresh: () => void;
}

export function LeaderboardView(props: LeaderboardViewProps) {
  const [tab, setTab] = useState("standings");

  return (
    <section className="space-y-5">
      <header>
        <h1 className="text-2xl font-bold tracking-tight">Leaderboard</h1>
        <p className="text-sm text-muted-foreground">
          Standings, global rankings, and match results.
        </p>
      </header>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="grid h-auto w-full grid-cols-3 sm:w-fit">
          <TabsTrigger className="min-h-10 px-3" value="standings">
            Standings
          </TabsTrigger>
          <TabsTrigger className="min-h-10 px-3" value="ranking">
            Ranking
          </TabsTrigger>
          <TabsTrigger className="min-h-10 px-3" value="recent-matches">
            Recent matches
          </TabsTrigger>
        </TabsList>
        <TabsContent value="standings" className="mt-5">
          <SeasonScheduleView {...props} displayMode="leaderboard" />
        </TabsContent>
        <TabsContent value="ranking" className="mt-5">
          <GlobalRankingView />
        </TabsContent>
        <TabsContent value="recent-matches" className="mt-5">
          <RecentMatchesView managerProfileId={props.myTeamId} />
        </TabsContent>
      </Tabs>
    </section>
  );
}
