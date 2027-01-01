interface MentalAttributes {
  discipline?: unknown;
  composure?: unknown;
}

interface Participant {
  age?: number;
  position: { onField: boolean };
  attributes: MentalAttributes;
  unmodifiedMental?: MentalAttributes;
}

// Always derive from the unboosted snapshot. Replaying a substitution must
// neither compound the bonus nor lose the original value at the 100 cap.
export function updateMatchMentors(players: Array<Participant>) {
  const oldest = players.reduce(
    (age, player) => (player.position.onField ? Math.max(age, player.age ?? 0) : age),
    0,
  );
  for (const player of players) {
    if (!player.position.onField || oldest < 29) {
      if (player.unmodifiedMental) {
        Object.assign(player.attributes, player.unmodifiedMental);
        delete player.unmodifiedMental;
      }
      continue;
    }
    const { discipline, composure } = player.attributes;
    const original = (player.unmodifiedMental ??= { discipline, composure });
    if (typeof original.discipline === "number") {
      player.attributes.discipline = Math.min(
        100,
        Math.floor((original.discipline * (oldest >= 34 ? 120 : 110)) / 100),
      );
    }
    if (typeof original.composure === "number") {
      player.attributes.composure = Math.min(
        100,
        Math.floor((original.composure * (oldest >= 34 ? 110 : 100)) / 100),
      );
    }
  }
}
