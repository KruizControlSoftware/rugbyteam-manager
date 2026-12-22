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
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { TriangleAlert } from "lucide-react";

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
    <TooltipContent className="max-h-72 max-w-sm overflow-y-auto border-slate-700 bg-slate-950 p-3 text-slate-200">
      <div className="mb-2 font-semibold text-sky-300">{player.name} attributes</div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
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
  const [nameFilter, setNameFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [positionFilter, setPositionFilter] = useState<PositionFilter>("ALL");
  const [categoryView, setCategoryView] = useState<CategoryFilter>("Core Physical");
  const [synergyPlayer, setSynergyPlayer] = useState<VirtualPlayer | null>(null);

  const activeCount = useMemo(() => players.filter((p) => p.status === "active").length, [players]);

  const youthCount = useMemo(() => players.filter((p) => p.status === "youth").length, [players]);

  const filteredData = useMemo(() => {
    const query = nameFilter.trim().toLowerCase();
    return players.filter((p) => {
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
            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-100">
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
                    Possible same-day boundary reached: {hits.join(", ")}
                  </TooltipContent>
                </Tooltip>
              )}
            </span>
          );
        },
      }),
      columnHelper.accessor("status", {
        header: "Status",
        cell: (info) => {
          const status = info.getValue();
          return status === "active" ? (
            <span className="inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-950/60 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
              {PLAYER_STATUS_LABELS.active}
            </span>
          ) : (
            <span className="inline-flex items-center rounded-full border border-amber-500/30 bg-amber-950/60 px-2 py-0.5 text-[11px] font-medium text-amber-300">
              Youth Academy
            </span>
          );
        },
      }),
      columnHelper.accessor("positionGroup", {
        header: "Position Group",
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
        header: "Manager Rapport",
        cell: (info) => {
          const level = info.getValue();
          return (
            <span
              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${getAttunementBadgeClass(level)}`}
            >
              {level}/100 · {getAttunementLabel(level)}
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
            size="sm"
            variant="outline"
            className="h-6 px-2 text-[11px]"
            onClick={() => setSynergyPlayer(info.row.original)}
          >
            Matrix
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
  }, [categoryView, possibleBoundaryHits]);

  const table = useTable({
    features,
    data: filteredData,
    columns,
  });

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
    <Card className="border-slate-800 bg-slate-900 text-slate-100">
      <CardHeader className="space-y-4 border-b border-slate-800 pb-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <CardTitle className="text-xl font-bold">
              Club Squad Roster ({players.length})
            </CardTitle>
            <CardDescription className="text-slate-400">
              {asOfDescription}
              <br />
              {PLAYER_STATUS_LABELS.active}: {activeCount}/{MAX_ACTIVE_PLAYERS} • Youth Academy:{" "}
              {youthCount}/{MAX_YOUTH_PLAYERS}
            </CardDescription>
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
                <SelectValue placeholder="Position Group" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL" className="text-xs">
                  All Position Groups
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
                  {table.getRowModel().rows.map((row) => (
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
              {table.getRowModel().rows.map((row) => {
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
                                className="truncate text-left text-sm font-semibold text-slate-100 underline decoration-dotted underline-offset-2"
                              >
                                {player.name}
                              </button>
                            </TooltipTrigger>
                            <PlayerAttributeTooltip player={player} keys={ALL_ATTRIBUTE_KEYS} />
                          </Tooltip>
                          {hits.length > 0 && (
                            <TriangleAlert
                              aria-label={`Possible boundary reached: ${hits.join(", ")}`}
                              className="size-4 shrink-0 text-orange-400"
                            />
                          )}
                        </div>
                        <p className="mt-1 text-xs text-slate-400">
                          {player.status === "active"
                            ? PLAYER_STATUS_LABELS.active
                            : "Youth Academy"}{" "}
                          · {player.positionGroup} · Age {player.age}
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 shrink-0 px-2 text-[11px]"
                        onClick={() => setSynergyPlayer(player)}
                      >
                        Synergy
                      </Button>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                      <span
                        className={`rounded-full border px-2 py-0.5 ${getAttunementBadgeClass(player.managerAttunement)}`}
                      >
                        Rapport {player.managerAttunement}/100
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
              Manager Rapport:{" "}
              <strong className="text-slate-200">
                {synergyPlayer
                  ? `${synergyPlayer.managerAttunement}/100 · ${getAttunementLabel(synergyPlayer.managerAttunement)}`
                  : "Poor"}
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
                      {level}/100 · {getAttunementLabel(level)}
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
