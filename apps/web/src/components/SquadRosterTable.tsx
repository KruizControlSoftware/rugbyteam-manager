import { orderedRoster, starterIds } from "@/lib/roster";
import { useMemo, useState } from "react";
import {
  createColumnHelper,
  createSortedRowModel,
  flexRender,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_basic,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import {
  getAttunementLabel,
  HEIGHT_LABELS,
  MAX_ACTIVE_PLAYERS,
  MAX_YOUTH_PLAYERS,
  PLAYER_ATTRIBUTE_RULES,
  PLAYER_STATUS_LABELS,
  PositionGroupSchema,
} from "@rugbyteam-manager/schemas";
import type {
  AttunementLevel,
  PlayerStatus,
  PositionGroup,
  VirtualPlayer,
} from "@rugbyteam-manager/schemas";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CircleHelp, Search, TriangleAlert } from "lucide-react";

interface SquadRosterTableProps {
  players: ReadonlyArray<VirtualPlayer>;
  asOfDescription: string;
  possibleBoundaryHits?: Record<string, Array<string>>;
}

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: {
    alphanumeric: sortFn_alphanumeric,
    basic: sortFn_basic,
  },
});

const columnHelper = createColumnHelper<typeof features, VirtualPlayer>();

type StatusFilter = "ALL" | PlayerStatus;
type PositionFilter = "ALL" | PositionGroup;

type CategoryFilter =
  | "ALL"
  | "Core Physical"
  | "Technical Skill"
  | "Mental Skill"
  | "Dynamic & Points";

type DisplayAttributeKey = keyof typeof PLAYER_ATTRIBUTE_RULES | "availableTrainingPoints";

const ATTRIBUTE_GROUPS: Record<
  Exclude<CategoryFilter, "ALL">,
  ReadonlyArray<DisplayAttributeKey>
> = {
  "Core Physical": ["constitution", "height", "strength", "speed", "agility", "stamina"],
  "Technical Skill": ["handling", "tackling", "rucking", "kicking"],
  "Mental Skill": ["vision", "composure", "discipline", "aggression"],
  "Dynamic & Points": ["energy", "morale", "availableTrainingPoints"],
};

const ALL_ATTRIBUTE_KEYS: ReadonlyArray<DisplayAttributeKey> =
  Object.values(ATTRIBUTE_GROUPS).flat();

function getAttributeValue(player: VirtualPlayer, key: DisplayAttributeKey): string {
  if (key === "height") {
    return HEIGHT_LABELS[player.height];
  }
  if (key === "energy") {
    return `${player.energy}%`;
  }
  if (key === "availableTrainingPoints") {
    return player.availableTrainingPoints.toLocaleString();
  }
  const value = player[key];
  return typeof value === "number" ? String(value) : "—";
}

function PlayerAttributeTooltip({
  player,
  keys,
}: {
  player: VirtualPlayer;
  keys: ReadonlyArray<DisplayAttributeKey>;
}) {
  return (
    <TooltipContent className="max-h-72 max-w-[min(24rem,92vw)] wrap-anywhere overflow-y-auto border-slate-700 bg-slate-950 p-3 text-slate-200">
      <div className="mb-2 font-semibold text-sky-300">{player.name} attributes</div>
      <div className="grid grid-cols-1 min-[400px]:grid-cols-2 gap-x-4 gap-y-1 text-xs">
        {keys.map((key) => (
          <div key={key} className="flex justify-between gap-3">
            <span className="text-slate-400">
              {key === "availableTrainingPoints"
                ? "Training points"
                : PLAYER_ATTRIBUTE_RULES[key]?.label}
            </span>
            <span className="font-mono tabular-nums">{getAttributeValue(player, key)}</span>
          </div>
        ))}
      </div>
    </TooltipContent>
  );
}

function getAttunementBadgeClass(level: AttunementLevel): string {
  if (level >= 75) {
    return "border-emerald-500/40 bg-emerald-950/70 text-emerald-300";
  }
  if (level >= 50) {
    return "border-sky-500/40 bg-sky-950/70 text-sky-300";
  }
  if (level >= 25) {
    return "border-amber-500/40 bg-amber-950/70 text-amber-300";
  }
  return "border-rose-500/40 bg-rose-950/70 text-rose-300";
}

function AttributeHeader({
  shortCode,
  ruleKey,
}: {
  shortCode: string;
  ruleKey: keyof typeof PLAYER_ATTRIBUTE_RULES;
}) {
  const rule = PLAYER_ATTRIBUTE_RULES[ruleKey];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="cursor-help underline decoration-slate-600 decoration-dotted underline-offset-4">
          {shortCode}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs border-slate-700 bg-slate-950 p-2.5 text-left font-normal text-slate-200">
        <div className="font-semibold text-sky-400">{rule.label}</div>
        <p className="mt-1 text-xs leading-relaxed text-slate-300">{rule.description}</p>
      </TooltipContent>
    </Tooltip>
  );
}

export function SquadRosterTable({
  players,
  asOfDescription,
  possibleBoundaryHits = {},
}: SquadRosterTableProps) {
  const [helpOpen, setHelpOpen] = useState(false);
  const starters = useMemo(() => starterIds(players), [players]);
  const nameClass = useMemo(
    () => (player: VirtualPlayer) =>
      player.status === "youth"
        ? "text-orange-400"
        : starters.has(player.id)
          ? "text-green-400"
          : "text-blue-400",
    [starters],
  );
  const [nameFilter, setNameFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [positionFilter, setPositionFilter] = useState<PositionFilter>("ALL");
  const [categoryView, setCategoryView] = useState<CategoryFilter>("Core Physical");
  const [synergyPlayer, setSynergyPlayer] = useState<VirtualPlayer | null>(null);

  const activeCount = useMemo(() => players.filter((p) => p.status === "active").length, [players]);

  const youthCount = useMemo(() => players.filter((p) => p.status === "youth").length, [players]);

  const filteredData = useMemo(() => {
    const query = nameFilter.trim().toLowerCase();
    return orderedRoster(players).filter((p) => {
      const matchesStatus = statusFilter === "ALL" || p.status === statusFilter;
      const matchesPosition = positionFilter === "ALL" || p.positionGroup === positionFilter;
      const matchesName = !query || p.name.toLowerCase().includes(query);
      return matchesStatus && matchesPosition && matchesName;
    });
  }, [players, nameFilter, statusFilter, positionFilter]);

  const columns = useMemo(() => {
    const baseCols = columnHelper.columns([
      columnHelper.accessor("name", {
        header: "Player",
        cell: (info) => {
          const hits = possibleBoundaryHits[info.row.original.id] ?? [];
          const hiddenAttributeKeys =
            categoryView === "ALL"
              ? []
              : ALL_ATTRIBUTE_KEYS.filter((key) => !ATTRIBUTE_GROUPS[categoryView].includes(key));
          return (
            <span
              className={`inline-flex items-center gap-1.5 font-semibold ${nameClass(info.row.original)}`}
            >
              {hiddenAttributeKeys.length > 0 ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      className="text-left underline decoration-dotted underline-offset-2"
                    >
                      {info.getValue()}
                    </button>
                  </TooltipTrigger>
                  <PlayerAttributeTooltip player={info.row.original} keys={hiddenAttributeKeys} />
                </Tooltip>
              ) : (
                info.getValue()
              )}
              {hits.length > 0 && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <TriangleAlert
                      aria-label="Possible attribute overflow or underflow"
                      className="size-4 shrink-0 text-orange-400"
                    />
                  </TooltipTrigger>
                  <TooltipContent>
                    The saved value reached a limit. The earlier value may be approximate for{" "}
                    {hits.join(", ")}.
                  </TooltipContent>
                </Tooltip>
              )}
            </span>
          );
        },
      }),
      columnHelper.accessor("positionGroup", {
        header: "Speciality",
        cell: (info) => (
          <span className="inline-flex items-center rounded bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-sky-300">
            {info.getValue()}
          </span>
        ),
      }),
      columnHelper.accessor("age", {
        header: "Age",
      }),
      columnHelper.accessor("managerAttunement", {
        header: "Loyalty",
        cell: (info) => {
          const level = info.getValue();
          return (
            <span
              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${getAttunementBadgeClass(level)}`}
            >
              {getAttunementLabel(level)}
            </span>
          );
        },
      }),
      columnHelper.display({
        id: "synergies",
        header: "Synergy",
        cell: (info) => (
          <Button
            type="button"
            aria-label={`View synergy for ${info.row.original.name}`}
            className="size-6 pointer-coarse:size-9 shrink-0 border border-sky-400 bg-blue-700 p-0 has-[>svg]:px-0 text-white hover:bg-blue-600"
            onClick={() => setSynergyPlayer(info.row.original)}
          >
            <Search size={12} className="size-3!" aria-hidden="true" />
          </Button>
        ),
      }),
    ]);

    const physicalCols = columnHelper.columns([
      columnHelper.accessor("constitution", {
        header: () => <AttributeHeader shortCode="CON" ruleKey="constitution" />,
      }),
      columnHelper.accessor("height", {
        header: () => <AttributeHeader shortCode="Height" ruleKey="height" />,
        cell: (info) => HEIGHT_LABELS[info.getValue()],
      }),
      columnHelper.accessor("strength", {
        header: () => <AttributeHeader shortCode="STR" ruleKey="strength" />,
      }),
      columnHelper.accessor("speed", {
        header: () => <AttributeHeader shortCode="SPD" ruleKey="speed" />,
      }),
      columnHelper.accessor("agility", {
        header: () => <AttributeHeader shortCode="AGI" ruleKey="agility" />,
      }),
      columnHelper.accessor("stamina", {
        header: () => <AttributeHeader shortCode="STA" ruleKey="stamina" />,
      }),
    ]);

    const technicalCols = columnHelper.columns([
      columnHelper.accessor("handling", {
        header: () => <AttributeHeader shortCode="HND" ruleKey="handling" />,
      }),
      columnHelper.accessor("tackling", {
        header: () => <AttributeHeader shortCode="TCK" ruleKey="tackling" />,
      }),
      columnHelper.accessor("rucking", {
        header: () => <AttributeHeader shortCode="RCK" ruleKey="rucking" />,
      }),
      columnHelper.accessor("kicking", {
        header: () => <AttributeHeader shortCode="KCK" ruleKey="kicking" />,
      }),
    ]);

    const mentalCols = columnHelper.columns([
      columnHelper.accessor("vision", {
        header: () => <AttributeHeader shortCode="VIS" ruleKey="vision" />,
      }),
      columnHelper.accessor("composure", {
        header: () => <AttributeHeader shortCode="CMP" ruleKey="composure" />,
      }),
      columnHelper.accessor("discipline", {
        header: () => <AttributeHeader shortCode="DSC" ruleKey="discipline" />,
      }),
      columnHelper.accessor("aggression", {
        header: () => <AttributeHeader shortCode="AGG" ruleKey="aggression" />,
      }),
    ]);

    const dynamicCols = columnHelper.columns([
      columnHelper.accessor("energy", {
        header: () => <AttributeHeader shortCode="NRG" ruleKey="energy" />,
        cell: (info) => `${info.getValue()}%`,
      }),
      columnHelper.accessor("morale", {
        header: () => <AttributeHeader shortCode="MOR" ruleKey="morale" />,
      }),
      columnHelper.accessor("availableTrainingPoints", {
        header: "Train Pts",
        cell: (info) => (
          <span className="font-medium text-emerald-400">{info.getValue().toLocaleString()}</span>
        ),
      }),
    ]);

    if (categoryView === "Core Physical") {
      return [...baseCols, ...physicalCols];
    }
    if (categoryView === "Technical Skill") {
      return [...baseCols, ...technicalCols];
    }
    if (categoryView === "Mental Skill") {
      return [...baseCols, ...mentalCols];
    }
    if (categoryView === "Dynamic & Points") {
      return [...baseCols, ...dynamicCols];
    }

    return [...baseCols, ...physicalCols, ...technicalCols, ...mentalCols, ...dynamicCols];
  }, [categoryView, possibleBoundaryHits, nameClass]);

  const table = useTable({
    features,
    data: filteredData,
    columns,
  });

  // Keep the academy below the A-side even after a manual column sort.
  const rows = [...table.getRowModel().rows].sort(
    (a, b) => Number(a.original.status === "youth") - Number(b.original.status === "youth"),
  );
  const categories: ReadonlyArray<CategoryFilter> = [
    "ALL",
    "Core Physical",
    "Technical Skill",
    "Mental Skill",
    "Dynamic & Points",
  ];

  const teammates = useMemo(() => {
    if (!synergyPlayer) {
      return [];
    }
    return players.filter((p) => p.id !== synergyPlayer.id);
  }, [players, synergyPlayer]);
  return (
    <Card className="min-w-0 border-slate-800 bg-slate-900 text-slate-100">
      <CardHeader className="space-y-4 border-b border-slate-800 pb-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <CardTitle className="flex items-center gap-1.5 text-xl font-bold">
              Club Squad Roster
              <Tooltip open={helpOpen} onOpenChange={setHelpOpen}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className="grid size-8 shrink-0 place-items-center text-sky-300 hover:text-sky-100"
                    aria-label="About the squad roster"
                    onClick={() => setHelpOpen(true)}
                  >
                    <CircleHelp className="size-5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent
                  className="max-w-[min(22rem,90vw)] bg-slate-950 text-slate-100"
                  sideOffset={6}
                >
                  {asOfDescription}
                  <br />
                  {PLAYER_STATUS_LABELS.active} {activeCount}/{MAX_ACTIVE_PLAYERS} • Youth Academy{" "}
                  {youthCount}/{MAX_YOUTH_PLAYERS}
                </TooltipContent>
              </Tooltip>
            </CardTitle>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant={statusFilter === "ALL" ? "default" : "outline"}
              className="h-8 px-3 text-xs"
              onClick={() => setStatusFilter("ALL")}
            >
              All ({players.length})
            </Button>
            <Button
              type="button"
              size="sm"
              variant={statusFilter === "active" ? "default" : "outline"}
              className="h-8 px-3 text-xs"
              onClick={() => setStatusFilter("active")}
            >
              {PLAYER_STATUS_LABELS.active} ({activeCount})
            </Button>
            <Button
              type="button"
              size="sm"
              variant={statusFilter === "youth" ? "default" : "outline"}
              className="h-8 px-3 text-xs"
              onClick={() => setStatusFilter("youth")}
            >
              Youth Academy ({youthCount})
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              placeholder="Search player name..."
              value={nameFilter}
              onChange={(e) => setNameFilter(e.target.value)}
              className="h-8 w-full sm:w-48 border-slate-700 bg-slate-950 text-xs"
            />

            <Select
              value={positionFilter}
              onValueChange={(val) => {
                if (val === "ALL") {
                  setPositionFilter("ALL");
                  return;
                }
                const parsed = PositionGroupSchema.safeParse(val);
                if (parsed.success) {
                  setPositionFilter(parsed.data);
                }
              }}
            >
              <SelectTrigger className="h-8 w-full sm:w-44 border-slate-700 bg-slate-950 text-xs">
                <SelectValue placeholder="Speciality" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL" className="text-xs">
                  All Specialities
                </SelectItem>
                {PositionGroupSchema.options.map((group) => (
                  <SelectItem key={group} value={group} className="text-xs">
                    {group}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-wrap gap-1">
            {categories.map((cat) => (
              <Button
                key={cat}
                type="button"
                size="sm"
                variant={categoryView === cat ? "default" : "outline"}
                className="h-8 px-2.5 text-xs"
                onClick={() => setCategoryView(cat)}
              >
                {cat}
              </Button>
            ))}
          </div>
        </div>
      </CardHeader>

      <CardContent className="pt-4">
        {filteredData.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 py-10 text-center text-sm text-slate-400">
            No players match the current filter.
          </div>
        ) : (
          <>
            <div className="hidden overflow-x-auto rounded-md border border-slate-800 lg:block">
              <Table>
                <TableHeader className="bg-slate-950/70">
                  {table.getHeaderGroups().map((headerGroup) => (
                    <TableRow key={headerGroup.id} className="border-slate-800">
                      {headerGroup.headers.map((header) => {
                        const canSort = header.column.getCanSort();
                        const sorted = header.column.getIsSorted();

                        return (
                          <TableHead
                            key={header.id}
                            className="whitespace-nowrap text-xs font-semibold text-slate-300"
                          >
                            {header.isPlaceholder ? null : canSort ? (
                              <button
                                type="button"
                                onClick={header.column.getToggleSortingHandler()}
                                className="flex items-center gap-1 hover:text-sky-400"
                              >
                                {flexRender(header.column.columnDef.header, header.getContext())}
                                <span className="text-[10px] text-slate-500">
                                  {sorted === "asc" ? "▲" : sorted === "desc" ? "▼" : "⇅"}
                                </span>
                              </button>
                            ) : (
                              flexRender(header.column.columnDef.header, header.getContext())
                            )}
                          </TableHead>
                        );
                      })}
                    </TableRow>
                  ))}
                </TableHeader>

                <TableBody>
                  {rows.map((row) => (
                    <TableRow key={row.id} className="border-slate-800 hover:bg-slate-800/50">
                      {row.getAllCells().map((cell) => (
                        <TableCell
                          key={cell.id}
                          className="whitespace-nowrap text-xs tabular-nums text-slate-200"
                        >
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <div className="space-y-2 lg:hidden">
              {rows.map((row) => {
                const player = row.original;
                const hits = possibleBoundaryHits[player.id] ?? [];
                return (
                  <article
                    key={player.id}
                    className="rounded-lg border border-slate-800 bg-slate-950/60 p-3"
                  >
                    <div className="flex min-w-0 items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <button
                                type="button"
                                className={`min-w-0 wrap-anywhere text-left text-sm font-semibold underline decoration-dotted underline-offset-2 ${nameClass(player)}`}
                              >
                                {player.name}
                              </button>
                            </TooltipTrigger>
                            <PlayerAttributeTooltip player={player} keys={ALL_ATTRIBUTE_KEYS} />
                          </Tooltip>
                          {hits.length > 0 && (
                            <TriangleAlert
                              aria-label={`Earlier values may be approximate for ${hits.join(", ")}`}
                              className="size-4 shrink-0 text-orange-400"
                            />
                          )}
                        </div>
                        <p className="mt-1 text-xs text-slate-400">
                          {player.positionGroup} · Age {player.age}
                        </p>
                      </div>
                      <Button
                        type="button"
                        aria-label={`View synergy for ${player.name}`}
                        className="size-6 pointer-coarse:size-9 shrink-0 border border-sky-400 bg-blue-700 p-0 has-[>svg]:px-0 text-white hover:bg-blue-600"
                        onClick={() => setSynergyPlayer(player)}
                      >
                        <Search size={12} className="size-3!" aria-hidden="true" />
                      </Button>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                      <span
                        className={`rounded-full border px-2 py-0.5 ${getAttunementBadgeClass(player.managerAttunement)}`}
                      >
                        Loyalty · {getAttunementLabel(player.managerAttunement)}
                      </span>
                      {categoryView !== "ALL" &&
                        ATTRIBUTE_GROUPS[categoryView].map((key) => (
                          <span key={key} className="rounded bg-slate-900 px-2 py-1 text-slate-300">
                            {key === "availableTrainingPoints"
                              ? "Train Pts"
                              : PLAYER_ATTRIBUTE_RULES[key]?.label}
                            :{" "}
                            <strong className="tabular-nums text-slate-100">
                              {getAttributeValue(player, key)}
                            </strong>
                          </span>
                        ))}
                    </div>
                  </article>
                );
              })}
            </div>
          </>
        )}
      </CardContent>

      {/* Teammate Synergy Matrix Dialog */}
      <Dialog
        open={synergyPlayer !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSynergyPlayer(null);
          }
        }}
      >
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto border-slate-800 bg-slate-900 text-slate-100">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold">
              {synergyPlayer?.name} — Teammate Synergy Matrix
            </DialogTitle>
            <DialogDescription className="text-slate-400">
              Loyalty:{" "}
              <strong className="text-slate-200">
                {synergyPlayer ? getAttunementLabel(synergyPlayer.managerAttunement) : "Poor"}
              </strong>{" "}
              • Attunement and teammate synergy range from 0 to 100.
            </DialogDescription>
          </DialogHeader>

          {synergyPlayer && (
            <div className="grid gap-2 pt-2 sm:grid-cols-2">
              {teammates.map((mate) => {
                const level: AttunementLevel = synergyPlayer.playerSynergies[mate.id] ?? 0;

                return (
                  <div
                    key={mate.id}
                    className="flex items-center justify-between rounded-md border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 pr-2">
                      <div className="truncate font-semibold text-slate-100">{mate.name}</div>
                      <div className="text-[11px] text-slate-400">
                        {mate.positionGroup} • {PLAYER_STATUS_LABELS[mate.status]}
                      </div>
                    </div>

                    <span
                      className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${getAttunementBadgeClass(level)}`}
                    >
                      {getAttunementLabel(level)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
