import { TEAM_SKILL_RULES } from "@rugbyteam-manager/schemas";
import type { TeamChemistryInput, TeamSkillKey } from "@rugbyteam-manager/schemas";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { RatingValue, ratingColor } from "@/components/ui/rating";

interface TeamChemistryCardProps {
  skills: TeamChemistryInput;
  asOfDescription: string;
}

const GROUPS: ReadonlyArray<{
  category: "Connection & Chemistry" | "Tactical Routine Mastery";
  keys: ReadonlyArray<TeamSkillKey>;
}> = [
  {
    category: "Connection & Chemistry",
    keys: ["scrumCohesion", "lineoutSynchronisation", "halfbackLink", "defensiveLineChemistry"],
  },
  {
    category: "Tactical Routine Mastery",
    keys: ["setPieceRoutines", "phasePlayStructure"],
  },
];

export function TeamChemistryCard({ skills, asOfDescription }: TeamChemistryCardProps) {
  return (
    <Card className="border-slate-800">
      <CardHeader className="border-b border-slate-800">
        <CardTitle className="text-xl font-bold">Team Chemistry &amp; Tactical Mastery</CardTitle>
        <CardDescription className="text-slate-400">
          Collective unit synergy and tactical system familiarity (0–100). Increases through team
          training and match play. {asOfDescription}
        </CardDescription>
      </CardHeader>

      <CardContent className="grid gap-6 md:grid-cols-2">
        {GROUPS.map((group) => (
          <div
            key={group.category}
            className="space-y-4 rounded-lg border border-slate-800 bg-card-deep p-4"
          >
            <h3 className="text-sm font-semibold uppercase tracking-wider text-sky-400">
              {group.category}
            </h3>

            <div className="striped-rows -mx-2 overflow-hidden rounded-md">
              {group.keys.map((key) => {
                const rule = TEAM_SKILL_RULES[key];
                const value = skills[key];

                return (
                  <div key={key} className="space-y-1.5 p-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-100">{rule.label}</span>
                      <RatingValue
                        value={value}
                        attribute={key}
                        suffix=" / 100"
                        className="font-bold tabular-nums"
                      />
                    </div>

                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-950 ring-1 ring-slate-400">
                      <div
                        className={`h-full rounded-full bg-current transition-all ${ratingColor(value, key)}`}
                        style={{ width: `${Math.min(100, Math.max(0, value))}%` }}
                      />
                    </div>

                    <p className="text-sm leading-5 text-slate-300">{rule.description}</p>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
