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
  MAX_ACTIVE_PLAYERS,
  MAX_YOUTH_PLAYERS,
  PositionGroupSchema,
} from "@rugbyteam-manager/schemas";
import type { PlayerStatus, PositionGroup, VirtualPlayer } from "@rugbyteam-manager/schemas";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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

interface SquadRosterTableProps {
  players: ReadonlyArray<VirtualPlayer>;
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

export function SquadRosterTable({ players }: SquadRosterTableProps) {
  const [nameFilter, setNameFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [positionFilter, setPositionFilter] = useState<PositionFilter>("ALL");
  const [categoryView, setCategoryView] = useState<CategoryFilter>("ALL");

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
        cell: (info) => <span className="font-semibold text-slate-100">{info.getValue()}</span>,
      }),
      columnHelper.accessor("status", {
        header: "Status",
        cell: (info) => {
          const status = info.getValue();
          return status === "active" ? (
            <span className="inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-950/60 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
              Active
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
    ]);

    const physicalCols = columnHelper.columns([
      columnHelper.accessor("constitution", { header: "CON" }),
      columnHelper.accessor("height", {
        header: "Height",
        cell: (info) => HEIGHT_LABELS[info.getValue()],
      }),
      columnHelper.accessor("strength", { header: "STR" }),
      columnHelper.accessor("speed", { header: "SPD" }),
      columnHelper.accessor("agility", { header: "AGI" }),
      columnHelper.accessor("stamina", { header: "STA" }),
    ]);

    const technicalCols = columnHelper.columns([
      columnHelper.accessor("handling", { header: "HND" }),
      columnHelper.accessor("tackling", { header: "TCK" }),
      columnHelper.accessor("rucking", { header: "RCK" }),
      columnHelper.accessor("kicking", { header: "KCK" }),
    ]);

    const mentalCols = columnHelper.columns([
      columnHelper.accessor("vision", { header: "VIS" }),
      columnHelper.accessor("composure", { header: "CMP" }),
      columnHelper.accessor("discipline", { header: "DSC" }),
      columnHelper.accessor("aggression", { header: "AGG" }),
    ]);

    const dynamicCols = columnHelper.columns([
      columnHelper.accessor("energy", {
        header: "NRG",
        cell: (info) => `${info.getValue()}%`,
      }),
      columnHelper.accessor("morale", { header: "MOR" }),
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
  }, [categoryView]);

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

  return (
    <Card className="border-slate-800 bg-slate-900 text-slate-100">
      <CardHeader className="space-y-4 border-b border-slate-800 pb-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <CardTitle className="text-xl font-bold">
              Club Squad Roster ({players.length})
            </CardTitle>
            <CardDescription className="text-slate-400">
              Active Squad: {activeCount}/{MAX_ACTIVE_PLAYERS} • Youth Academy: {youthCount}/
              {MAX_YOUTH_PLAYERS}
            </CardDescription>
          </div>

          {/* Status Filter Toggle: All / Active / Youth Academy */}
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
              Active ({activeCount})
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

        {/* Search, Position Group Filter & Attribute Category Filter Row */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              placeholder="Search player name..."
              value={nameFilter}
              onChange={(e) => setNameFilter(e.target.value)}
              className="h-8 w-48 border-slate-700 bg-slate-950 text-xs"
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
              <SelectTrigger className="h-8 w-44 border-slate-700 bg-slate-950 text-xs">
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
          <div className="overflow-x-auto rounded-md border border-slate-800">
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
        )}
      </CardContent>
    </Card>
  );
}
