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
import { HEIGHT_LABELS } from "@rugbyteam-manager/schemas";
import type { VirtualPlayer } from "@rugbyteam-manager/schemas";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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

type CategoryFilter =
  | "ALL"
  | "Core Physical"
  | "Technical Skill"
  | "Mental Skill"
  | "Dynamic & Points";

export function SquadRosterTable({ players }: SquadRosterTableProps) {
  const [nameFilter, setNameFilter] = useState("");
  const [categoryView, setCategoryView] = useState<CategoryFilter>("ALL");

  const filteredData = useMemo(() => {
    const query = nameFilter.trim().toLowerCase();
    if (!query) {
      return [...players];
    }
    return players.filter((p) => p.name.toLowerCase().includes(query));
  }, [players, nameFilter]);

  const columns = useMemo(() => {
    const baseCols = columnHelper.columns([
      columnHelper.accessor("name", {
        header: "Player",
        cell: (info) => <span className="font-semibold text-slate-100">{info.getValue()}</span>,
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
      <CardHeader className="flex flex-col gap-4 border-b border-slate-800 pb-4 md:flex-row md:items-center md:justify-between">
        <div>
          <CardTitle className="text-xl font-bold">Club Squad Roster ({players.length})</CardTitle>
          <CardDescription className="text-slate-400">
            Click any column header to sort, or filter by player name and attribute group.
          </CardDescription>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Input
            placeholder="Search player name..."
            value={nameFilter}
            onChange={(e) => setNameFilter(e.target.value)}
            className="h-8 w-52 border-slate-700 bg-slate-950 text-xs"
          />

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
        {players.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 py-10 text-center text-sm text-slate-400">
            No players signed yet. Use the Academy Prospect form above to recruit your first player.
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
