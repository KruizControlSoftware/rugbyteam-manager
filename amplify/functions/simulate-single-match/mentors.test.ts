import { expect, test } from "vite-plus/test";
import { updateMatchMentors } from "./mentors";

test("match mentors use the strongest on-field bonus and restore base values on substitution", () => {
  const team = [20, 29, 33, 34].map((age) => ({
    age,
    attributes: { discipline: 93, composure: 57 },
    position: { onField: age < 34 },
  }));
  updateMatchMentors(team);
  expect(team[0].attributes).toEqual({ discipline: 100, composure: 57 });
  expect(team[3].attributes.discipline).toBe(93);
  team[3].position.onField = true;
  updateMatchMentors(team);
  updateMatchMentors(team);
  expect(team[0].attributes).toEqual({ discipline: 100, composure: 62 });
  team[3].position.onField = false;
  updateMatchMentors(team);
  expect(team[0].attributes.composure).toBe(57);
  team[1].position.onField = team[2].position.onField = false;
  updateMatchMentors(team);
  for (const p of team) {
    expect(p.attributes).toEqual({ discipline: 93, composure: 57 });
  }
});
