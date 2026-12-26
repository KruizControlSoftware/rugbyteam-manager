import silverRobot from "@/assets/bot-team.svg?raw";

export const BOT_AVATAR = `data:image/svg+xml;utf8,${encodeURIComponent(silverRobot)}`;

export function BotAvatar() {
  return (
    <img
      src={BOT_AVATAR}
      alt="Bot"
      title="Computer-controlled team"
      width={20}
      height={20}
      className="ml-1.5 inline-block size-5 align-middle"
    />
  );
}

export function TeamName({ name, bot }: { name: string; bot?: boolean }) {
  return bot ? <span className="robot-team-name">{name}</span> : name;
}
