import { BackToTop } from "./BackToTop";
import type { RosterCategory } from "@/lib/roster";
import {
  orderedRoster,
  playerAttributePriority,
  rosterAttributes,
  rosterCategories,
  rosterGroup,
  rosterPosition,
  rosterPositionLabel,
  rosterPositionOrder,
  rosterPositions,
  starterIds,
  synergyGroups,
  synergyTeammates,
  usesSynergyColor,
} from "@/lib/roster";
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
  HEIGHT_LABELS,
  PLAYER_ATTRIBUTE_RULES,
  PLAYER_STATUS_LABELS,
  PositionGroupSchema,
} from "@rugbyteam-manager/schemas";
import type { PlayerStatus, PositionGroup, VirtualPlayer } from "@rugbyteam-manager/schemas";
import { Button } from "@/components/ui/button";
import { PriorityLabel, RatingBadge, RatingValue } from "@/components/ui/rating";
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
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { CircleHelp, Search, TriangleAlert } from "lucide-react";

interface SquadRosterTableProps {
  players: ReadonlyArray<VirtualPlayer>;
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

type RosterRow = VirtualPlayer & {
  nameColor: string;
  boundaryHits: ReadonlyArray<string>;
};

const columnHelper = createColumnHelper<typeof features, RosterRow>();

type StatusFilter = "ALL" | PlayerStatus;
type SpecialityFilter = "ALL" | PositionGroup;
const rosterColors = ["text-green-400", "text-blue-400", "text-orange-400"] as const;
const categoryLabels: Record<RosterCategory, string> = {
  ALL: "ALL",
  "Core Physical": "Physical",
  "Technical Skill": "Technical",
  "Mental Skill": "Mental",
};

type DisplayAttributeKey = ReturnType<typeof rosterAttributes>[number][0];

function getAttributeValue(player: VirtualPlayer, key: DisplayAttributeKey) {
  if (key === "height") {
    return HEIGHT_LABELS[player.height];
  }
  const value = player[key];
  return typeof value === "number" ? (
    <RatingValue
      value={value}
      attribute={key}
      player={player}
      suffix={key === "energy" ? "%" : ""}
    />
  ) : (
    "—"
  );
}

function PlayerName({ player }: { player: VirtualPlayer }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" className="min-w-0 truncate text-left no-underline">
          {player.name}
        </button>
      </TooltipTrigger>
      <TooltipContent
        collisionPadding={8}
        sideOffset={6}
        className="max-w-[92vw] bg-slate-950 font-semibold text-sky-300"
      >
        {rosterPositionLabel(player)}
      </TooltipContent>
    </Tooltip>
  );
}

const columnHelp = new Map(
  Object.entries({
    name: (
      <span className="grid gap-0.5 whitespace-pre font-mono">
        <span className={rosterColors[0]}>Green : Starting XV</span>
        <span className={rosterColors[1]}>{"Blue  : Replacement"}</span>
        <span className={rosterColors[2]}>Orange: Youth player</span>
      </span>
    ),
    positionGroup: (
      <span className="grid gap-0.5">
        {PositionGroupSchema.options.map((group) => (
          <span key={group}>{group}</span>
        ))}
      </span>
    ),
    age: "Youth players join at ages 15–18. At season end, 19-year-olds move to the A-side if there is room. Otherwise, they leave the club. Players aged 36 retire at season end.",
    managerAttunement:
      "Players with a low loyalty will trust their own calculations more than the instructions given by their manager.",
    synergies:
      "Opens up a dialog, revealing how well this player is adapted to the play-style of his club-mates. Not all players need a mutually high synergy",
  }),
);

function AttributeHeader({
  shortCode,
  ruleKey,
  players,
}: {
  shortCode: string;
  ruleKey: DisplayAttributeKey;
  players: ReadonlyArray<VirtualPlayer>;
}) {
  const rule = PLAYER_ATTRIBUTE_RULES[ruleKey];
  // A column has a single priority only when all visible templates agree.
  const priorities = new Set(
    players.map((player) =>
      ruleKey === "height" ? undefined : playerAttributePriority(player, ruleKey),
    ),
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="underline decoration-slate-600 decoration-dotted underline-offset-4">
          {shortCode}
        </span>
      </TooltipTrigger>
      <TooltipContent
        collisionPadding={8}
        className="max-w-[min(20rem,92vw)] border-slate-700 bg-slate-950 p-2.5 text-left font-normal text-slate-200"
      >
        <div className="flex items-center gap-2 font-semibold text-sky-400">
          {rule.label}
          {priorities.size === 1 && (
            <PriorityLabel columnWide priority={priorities.values().next().value} />
          )}
        </div>
        <p className="mt-1 text-xs leading-relaxed text-slate-300">{rule.description}</p>
      </TooltipContent>
    </Tooltip>
  );
}

export function SquadRosterTable({ players, possibleBoundaryHits }: SquadRosterTableProps) {
  const [helpOpen, setHelpOpen] = useState(false);
  const starters = useMemo(() => starterIds(players), [players]);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [speciality, setSpeciality] = useState<SpecialityFilter>("ALL");
  const [positionFilter, setPositionFilter] = useState("ALL");
  const [categoryView, setCategoryView] = useState<RosterCategory>("Core Physical");
  const [synergyPlayerId, setSynergyPlayerId] = useState<string | null>(null);
  const synergyPlayer = players.find((player) => player.id === synergyPlayerId) ?? null;

  const activeCount = useMemo(() => players.filter((p) => p.status === "active").length, [players]);

  const youthCount = useMemo(() => players.filter((p) => p.status === "youth").length, [players]);

  const positions = rosterPositions(speciality);
  const hasCustomPlayers = players.some(
    (player) =>
      rosterPosition(player) === "CUSTOM" &&
      (speciality === "ALL" || player.positionGroup === speciality),
  );
  // A new speciality or refreshed squad can remove the selected position.
  const positionAvailable =
    positionFilter === "CUSTOM"
      ? hasCustomPlayers
      : positions.some((position) => String(position.number) === positionFilter);
  if (positionFilter !== "ALL" && !positionAvailable) {
    setPositionFilter("ALL");
  }

  const filteredData = useMemo(() => {
    return orderedRoster(players)
      .filter((p) => {
        const matchesStatus = statusFilter === "ALL" || p.status === statusFilter;
        const matchesSpeciality = speciality === "ALL" || p.positionGroup === speciality;
        const matchesPosition = positionFilter === "ALL" || rosterPosition(p) === positionFilter;
        return matchesStatus && matchesSpeciality && matchesPosition;
      })
      .map((player) => ({
        ...player,
        nameColor: rosterColors[rosterGroup(player, starters)],
        boundaryHits: possibleBoundaryHits?.[player.id] ?? [],
      }));
  }, [players, statusFilter, speciality, positionFilter, starters, possibleBoundaryHits]);

  const attributes = rosterAttributes(categoryView);
  // flexRender mounts these functions as React components. Keep their identities
  // stable when the dashboard refreshes its projections while a user is reading.
  const columns = useMemo(() => {
    const baseCols = columnHelper.columns([
      columnHelper.accessor("name", {
        header: "Player",
        cell: (info) => {
          const { nameColor, boundaryHits: hits } = info.row.original;
          return (
            <span
              className={`inline-flex max-w-[calc(50cqi-1rem)] items-center gap-1.5 font-semibold ${nameColor}`}
            >
              <PlayerName player={info.row.original} />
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
        sortFn: (a, b) => rosterPositionOrder(a.original) - rosterPositionOrder(b.original),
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
        sortDescFirst: true,
        cell: (info) => (
          <RatingBadge value={info.getValue()} className="inline-flex items-center" />
        ),
      }),
      columnHelper.display({
        id: "synergies",
        header: "Synergy",
        cell: (info) => (
          <Button
            type="button"
            aria-label={`View synergy for ${info.row.original.name}`}
            className="size-6 pointer-coarse:size-9 shrink-0 border border-sky-400 bg-blue-700 p-0 has-[>svg]:px-0 text-white hover:bg-blue-600"
            onClick={() => setSynergyPlayerId(info.row.original.id)}
          >
            <Search size={14} className="size-3.5!" aria-hidden="true" />
          </Button>
        ),
      }),
    ]);

    const attributeCols = columnHelper.columns(
      attributes.map(([key, shortCode]) =>
        columnHelper.accessor(key, {
          sortDescFirst: key !== "aggression",
          header: (info) => (
            <AttributeHeader
              shortCode={shortCode}
              ruleKey={key}
              players={info.table.options.data}
            />
          ),
          cell: (info) => getAttributeValue(info.row.original, key),
        }),
      ),
    );
    return [...baseCols, ...attributeCols];
  }, [attributes]);

  const table = useTable({
    features,
    data: filteredData,
    getRowId: (player) => player.id,
    columns,
    enableMultiSort: false,
    sortDescFirst: false,
  });

  // Preserve the table's name, speciality, age or loyalty ordering within
  // each group. For numeric attributes the group breaks ties in either direction.
  const sortedAttribute = attributes.find(([key]) => table.getColumn(key)?.getIsSorted())?.[0];
  const direction =
    sortedAttribute && table.getColumn(sortedAttribute)?.getIsSorted() === "desc" ? -1 : 1;
  const rows = [...table.getRowModel().rows].sort((a, b) => {
    const difference = sortedAttribute
      ? (a.original[sortedAttribute] - b.original[sortedAttribute]) * direction
      : 0;
    return difference || rosterGroup(a.original, starters) - rosterGroup(b.original, starters);
  });
  return (
    <Card id="club-roster" tabIndex={-1} className="min-w-0 border-slate-800">
      <CardHeader className="space-y-4 border-b border-slate-800">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <CardTitle className="flex items-center gap-1.5 text-xl font-bold">
              Club Roster
              <Tooltip open={helpOpen} onOpenChange={setHelpOpen}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className="grid size-8 shrink-0 place-items-center text-sky-300 hover:text-sky-100"
                    aria-label="About the club roster"
                    onClick={() => setHelpOpen(true)}
                  >
                    <CircleHelp className="size-5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent
                  className="max-w-[min(22rem,90vw)] bg-slate-950 text-slate-100"
                  sideOffset={6}
                >
                  Today&apos;s training, regeneration and injury effects are projections and have no
                  impact on today&apos;s matches.
                </TooltipContent>
              </Tooltip>
            </CardTitle>
          </div>

          <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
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
          <div className="grid w-full min-w-0 grid-cols-1 items-center gap-2 min-[450px]:grid-cols-2 sm:w-auto sm:grid-cols-[10rem_12rem]">
            <Select
              value={speciality}
              onValueChange={(value) =>
                setSpeciality(value === "ALL" ? "ALL" : PositionGroupSchema.parse(value))
              }
            >
              <SelectTrigger
                aria-label="Filter by speciality"
                size="sm"
                className="w-full min-w-0 border-slate-700 bg-slate-950 text-xs"
              >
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
            <PositionFilter
              label="Filter by position"
              value={positionFilter}
              onChange={setPositionFilter}
              speciality={speciality}
              hasCustomPlayers={hasCustomPlayers}
            />
          </div>

          <div className="ml-auto flex flex-wrap justify-end gap-1">
            {rosterCategories.map((cat) => (
              <Button
                key={cat}
                type="button"
                size="sm"
                variant={categoryView === cat ? "default" : "outline"}
                className="h-8 px-2.5 text-xs"
                onClick={() => setCategoryView(cat)}
              >
                {categoryLabels[cat]}
              </Button>
            ))}
          </div>
        </div>
      </CardHeader>

      <CardContent className="min-w-0">
        {filteredData.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 py-10 text-center text-sm text-slate-400">
            No players match the current filter.
          </div>
        ) : (
          <div className="min-w-0 rounded-md border border-slate-800">
            <Table aria-label="Club Roster" className="min-w-max whitespace-nowrap">
              <TooltipProvider delayDuration={600} skipDelayDuration={0}>
                <TableHeader>
                  {table.getHeaderGroups().map((headerGroup) => (
                    <TableRow key={headerGroup.id} className="border-slate-800">
                      {headerGroup.headers.map((header) => {
                        const canSort = header.column.getCanSort();
                        const sorted = header.column.getIsSorted();

                        const title = flexRender(
                          header.column.columnDef.header,
                          header.getContext(),
                        );
                        const help = columnHelp.get(header.column.id);
                        const control = canSort ? (
                          <button
                            type="button"
                            onClick={header.column.getToggleSortingHandler()}
                            className="flex items-center gap-1 hover:text-sky-400"
                          >
                            {title}
                            {/* Changing the sort glyph must not resize either column. */}
                            <span
                              aria-hidden="true"
                              className="w-3 shrink-0 text-center text-[10px] text-slate-500"
                            >
                              {sorted === "asc" ? "▲" : sorted === "desc" ? "▼" : "⇅"}
                            </span>
                          </button>
                        ) : (
                          <button type="button">{title}</button>
                        );
                        return (
                          <TableHead
                            key={header.id}
                            aria-sort={
                              sorted === "asc"
                                ? "ascending"
                                : sorted === "desc"
                                  ? "descending"
                                  : undefined
                            }
                            className="whitespace-nowrap text-xs font-semibold text-slate-300"
                          >
                            {header.isPlaceholder ? null : help ? (
                              <Tooltip>
                                <TooltipTrigger asChild>{control}</TooltipTrigger>
                                <TooltipContent
                                  sideOffset={6}
                                  collisionPadding={8}
                                  className={`whitespace-normal bg-slate-950 text-slate-100 ${
                                    header.column.id === "positionGroup" ||
                                    header.column.id === "managerAttunement"
                                      ? "max-w-[min(14rem,70vw)]"
                                      : "max-w-[min(21rem,90vw)]"
                                  }`}
                                >
                                  {help}
                                </TooltipContent>
                              </Tooltip>
                            ) : (
                              control
                            )}
                          </TableHead>
                        );
                      })}
                    </TableRow>
                  ))}
                </TableHeader>
              </TooltipProvider>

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
        )}
      </CardContent>

      <BackToTop focusId="club-roster" smallOnly />

      {/* Teammate Synergy Matrix Dialog */}
      <Dialog
        open={synergyPlayer !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSynergyPlayerId(null);
          }
        }}
      >
        {synergyPlayer && (
          <SynergyMatrix
            key={synergyPlayer.id}
            player={synergyPlayer}
            players={players}
            starters={starters}
          />
        )}
      </Dialog>
    </Card>
  );
}

function PositionFilter({
  value,
  onChange,
  speciality = "ALL",
  hasCustomPlayers,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  speciality?: SpecialityFilter;
  hasCustomPlayers: boolean;
  label: string;
}) {
  const positions = rosterPositions(speciality);
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        aria-label={label}
        size="sm"
        className="w-full min-w-0 border-slate-700 bg-slate-950 text-xs"
      >
        <SelectValue placeholder="Position" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="ALL" className="text-xs">
          All Positions
        </SelectItem>
        {positions.map((position) => (
          <SelectItem key={position.number} value={String(position.number)} className="text-xs">
            {position.number}. {position.label}
          </SelectItem>
        ))}
        {hasCustomPlayers && (
          <SelectItem value="CUSTOM" className="text-xs">
            Custom Setting
          </SelectItem>
        )}
      </SelectContent>
    </Select>
  );
}

function SynergyMatrix({
  player,
  players,
  starters,
}: {
  player: VirtualPlayer;
  players: ReadonlyArray<VirtualPlayer>;
  starters: ReadonlySet<string>;
}) {
  const [group, setGroup] = useState<(typeof synergyGroups)[number]>("All club-mates");
  const [position, setPosition] = useState("ALL");
  const [onlyAffected, setOnlyAffected] = useState(false);
  const teammates = synergyTeammates(players, player, starters, group, position, onlyAffected);
  const hasCustomPlayers = players.some(
    (p) => p.id !== player.id && rosterPosition(p) === "CUSTOM",
  );
  return (
    <DialogContent className="max-h-[90dvh] grid-rows-[auto_minmax(0,1fr)] overflow-hidden border-slate-800 bg-slate-900 p-4 text-slate-100 sm:max-w-[min(64rem,calc(100%-2rem))] sm:p-6">
      <DialogHeader className="min-w-0 gap-3">
        <DialogTitle className="wrap-anywhere pr-6 text-lg font-bold">
          <span className={rosterColors[rosterGroup(player, starters)]}>{player.name}</span> —
          Teammate Synergy Matrix
        </DialogTitle>
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto_9rem_11rem]">
          <DialogDescription className="text-left font-semibold text-sky-300">
            {rosterPositionLabel(player)}
          </DialogDescription>
          <label className="flex min-h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap text-xs font-medium">
            <input
              type="checkbox"
              checked={onlyAffected}
              onChange={(event) => setOnlyAffected(event.currentTarget.checked)}
              className="size-4 cursor-pointer accent-sky-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300"
            />
            Only Affected
          </label>
          <div className="col-span-full grid min-w-0 gap-2 min-[420px]:grid-cols-[minmax(0,9fr)_minmax(0,11fr)] sm:contents">
            <Select
              value={group}
              onValueChange={(value) =>
                setGroup(synergyGroups.find((item) => item === value) ?? "All club-mates")
              }
            >
              <SelectTrigger
                aria-label="Filter club-mates by squad"
                size="sm"
                className="w-full min-w-0 border-slate-700 bg-slate-950 text-xs"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {synergyGroups.map((item) => (
                  <SelectItem key={item} value={item} className="text-xs">
                    {item}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <PositionFilter
              label="Filter club-mates by position"
              value={position}
              onChange={setPosition}
              hasCustomPlayers={hasCustomPlayers}
            />
          </div>
        </div>
      </DialogHeader>
      {teammates.length === 0 ? (
        <p role="status" className="py-6 text-center text-sm text-slate-300">
          No club-mates match these filters.
        </p>
      ) : (
        <ul className="grid min-h-0 min-w-0 content-start gap-2 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
          {teammates.map((mate) => {
            const level = player.playerSynergies[mate.id] ?? 0;
            return (
              <li
                key={mate.id}
                className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="wrap-anywhere font-semibold">
                    <span className={rosterColors[rosterGroup(mate, starters)]}>{mate.name}</span>{" "}
                    <span className="whitespace-nowrap text-white">({mate.age})</span>
                  </div>
                  <div className="text-[11px] text-slate-400">{rosterPositionLabel(mate)}</div>
                </div>
                <RatingBadge
                  value={level}
                  monochrome={!usesSynergyColor(player, mate)}
                  className="shrink-0 border"
                />
              </li>
            );
          })}
        </ul>
      )}
    </DialogContent>
  );
}
