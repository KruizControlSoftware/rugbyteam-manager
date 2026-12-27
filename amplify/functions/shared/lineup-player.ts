// Both the full Player query and the smaller preview projection feed the same
// selection rules. Keep the original row separate from the normalized inputs.
export function lineupPlayer<
  T extends {
    id: string;
    createdAt: string;
    status: unknown;
    lineupSlot: unknown;
    templatePosition: unknown;
    templateApplied: unknown;
  },
>(row: T) {
  return {
    id: row.id,
    createdAt: row.createdAt,
    status: typeof row.status === "string" ? row.status : "",
    lineupSlot: typeof row.lineupSlot === "number" ? row.lineupSlot : null,
    templatePosition: typeof row.templatePosition === "number" ? row.templatePosition : null,
    templateApplied: row.templateApplied !== false,
    row,
  };
}
