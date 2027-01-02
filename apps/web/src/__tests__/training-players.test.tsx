import { expect, test, vi } from "vite-plus/test";
import {
  BUILTIN_TRAINING_OPTIONS,
  TrainingScheduleEntrySchema,
  VirtualPlayerSchema,
} from "@rugbyteam-manager/schemas";
import type { ReactNode } from "react";
import { TrainingPlayers } from "../components/TrainingPlayers";
import { Dialog } from "../components/ui/dialog";
import { renderWithTooltips } from "./render-with-tooltips";

// Render the dialog contents in place since a server render has no portal target.
vi.mock(import("../components/ui/dialog"), async (original) => ({
  ...(await original()),
  DialogContent: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));

const camp = BUILTIN_TRAINING_OPTIONS.find((option) => option.name === "Wilderness Survival Camp")!;
const entry = TrainingScheduleEntrySchema.parse({
  id: "camp",
  managerProfileId: "club",
  weekNumber: 1,
  trainingOptionId: camp.id,
  exerciseName: camp.name,
  startDay: 1,
  laneIndex: 0,
  durationDays: 3,
  trainingLanes: 3,
  participantIds: [],
});

test("Add players has one Tab stop per row and describes the full player details on the checkbox", () => {
  const players = Array.from({ length: 35 }, (_, index) =>
    VirtualPlayerSchema.parse({
      id: String(index),
      name: index ? "Player " + index : "Maximilian Alexander Robertson",
      age: 20,
      templatePosition: 1,
      templateApplied: true,
      status: index < 25 ? "active" : "youth",
    }),
  );
  const html = renderWithTooltips(
    <Dialog open>
      <TrainingPlayers
        entry={entry}
        option={camp}
        entries={[entry]}
        optionMap={new Map([[camp.id, camp]])}
        available={players}
        players={players}
        busy={false}
        cancel={vi.fn()}
        submit={vi.fn()}
        restoreFocus={vi.fn()}
        notice={null}
      />
    </Dialog>,
  );
  const rows = html.match(/<label\b.*?<\/label>/g) ?? [];
  expect(rows).toHaveLength(players.length);
  for (const row of rows) {
    expect(row).toMatch(
      /<input[^>]*type="checkbox"[^>]*aria-description="Age 20, Loosehead Prop\. Quality \d of 5 stars\. Projected Quality gain \d+\.\d\d\./,
    );
    expect(row).toContain("left and right arrow keys");
    expect(row.match(/tabindex="-1"/g)).toHaveLength(4);
    expect(row).not.toContain('tabindex="0"');
  }
  expect(html).toContain('aria-label="Maximilian Alexander Robertson"');
});
