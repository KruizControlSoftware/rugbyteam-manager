interface TrainingDrillIconProps {
  name: string;
  level: "Team" | "Group" | "Individual";
  className?: string;
}

export function TrainingDrillIcon({ name, level, className = "h-9 w-9" }: TrainingDrillIconProps) {
  const lower = name.toLowerCase();

  // Scrum / Maul / Strength
  if (lower.includes("scrum") || lower.includes("maul") || lower.includes("sled")) {
    return (
      <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
        <rect
          width="48"
          height="48"
          rx="10"
          className="fill-emerald-950/90 stroke-emerald-500/40"
          strokeWidth="1.5"
        />
        <circle cx="15" cy="18" r="4" className="fill-emerald-400" />
        <circle cx="33" cy="18" r="4" className="fill-sky-400" />
        <path
          d="M9 32c0-4 3-7 6-7h4l5 4 5-4h4c3 0 6 3 6 7"
          stroke="#34d399"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path d="M21 25l3 3 3-3" stroke="#fbbf24" strokeWidth="2" strokeLinecap="round" />
      </svg>
    );
  }

  // Lineout / Aerial
  if (lower.includes("lineout") || lower.includes("aerial") || lower.includes("back-three")) {
    return (
      <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
        <rect
          width="48"
          height="48"
          rx="10"
          className="fill-sky-950/90 stroke-sky-500/40"
          strokeWidth="1.5"
        />
        <ellipse
          cx="24"
          cy="10"
          rx="5"
          ry="3.2"
          transform="rotate(-20 24 10)"
          className="fill-amber-400"
        />
        <circle cx="24" cy="19" r="3.5" className="fill-sky-300" />
        <path
          d="M24 23v11M18 28l6-5 6 5"
          stroke="#38bdf8"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M13 38v-7l5-3M35 38v-7l-5-3"
          stroke="#94a3b8"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // Kicking / Posts
  if (lower.includes("kick") || lower.includes("drop-goal")) {
    return (
      <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
        <rect
          width="48"
          height="48"
          rx="10"
          className="fill-amber-950/90 stroke-amber-500/40"
          strokeWidth="1.5"
        />
        <path
          d="M16 10v28M32 10v28M16 25h16"
          stroke="#f8fafc"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        <ellipse
          cx="24"
          cy="16"
          rx="4.5"
          ry="2.8"
          transform="rotate(-25 24 16)"
          className="fill-amber-400"
        />
        <path d="M12 37c4-6 8-12 12-18" stroke="#fbbf24" strokeWidth="1.5" strokeDasharray="2 2" />
      </svg>
    );
  }

  // Tackle / Defense / Breakdown / Jackal
  if (
    lower.includes("tackle") ||
    lower.includes("defens") ||
    lower.includes("blitz") ||
    lower.includes("breakdown") ||
    lower.includes("jackal")
  ) {
    return (
      <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
        <rect
          width="48"
          height="48"
          rx="10"
          className="fill-rose-950/90 stroke-rose-500/40"
          strokeWidth="1.5"
        />
        <path
          d="M24 10l12 5v9c0 8-5 13-12 16-7-3-12-8-12-16v-9l12-5z"
          stroke="#fb7185"
          strokeWidth="2.2"
          fill="#881337"
          fillOpacity="0.35"
        />
        <path
          d="M19 24l3.5 3.5L30 20"
          stroke="#fde047"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  // Gym / Conditioning / Bronco / Ladder
  if (
    lower.includes("bronco") ||
    lower.includes("power") ||
    lower.includes("hypertrophy") ||
    lower.includes("ladder") ||
    lower.includes("footwork")
  ) {
    return (
      <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
        <rect
          width="48"
          height="48"
          rx="10"
          className="fill-orange-950/90 stroke-orange-500/40"
          strokeWidth="1.5"
        />
        <path d="M11 24h26" stroke="#fb923c" strokeWidth="3" strokeLinecap="round" />
        <rect x="8" y="17" width="4" height="14" rx="1.5" className="fill-amber-400" />
        <rect x="36" y="17" width="4" height="14" rx="1.5" className="fill-amber-400" />
        <rect x="13" y="19" width="3" height="10" rx="1" className="fill-orange-300" />
        <rect x="32" y="19" width="3" height="10" rx="1" className="fill-orange-300" />
      </svg>
    );
  }

  // Video / Law / Tactical Dossier / Leadership
  if (
    lower.includes("video") ||
    lower.includes("law") ||
    lower.includes("dossier") ||
    lower.includes("leadership")
  ) {
    return (
      <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
        <rect
          width="48"
          height="48"
          rx="10"
          className="fill-indigo-950/90 stroke-indigo-500/40"
          strokeWidth="1.5"
        />
        <rect x="12" y="11" width="24" height="27" rx="3" stroke="#818cf8" strokeWidth="2" />
        <path
          d="M17 19l4 4m0-4l-4 4M27 28l4 4m0-4l-4 4"
          stroke="#34d399"
          strokeWidth="2"
          strokeLinecap="round"
        />
        <path d="M22 22c3 0 5 2 6 5" stroke="#fbbf24" strokeWidth="1.8" strokeDasharray="2 2" />
      </svg>
    );
  }

  // Matches / Friendly / 7s Tournament
  if (
    lower.includes("friendly") ||
    lower.includes("probables") ||
    lower.includes("7s") ||
    lower.includes("cup")
  ) {
    return (
      <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
        <rect
          width="48"
          height="48"
          rx="10"
          className="fill-yellow-950/90 stroke-yellow-500/40"
          strokeWidth="1.5"
        />
        <path
          d="M17 12h14v9c0 4-3 7-7 7s-7-3-7-7v-9z"
          stroke="#facc15"
          strokeWidth="2.2"
          fill="#eab308"
          fillOpacity="0.25"
        />
        <path
          d="M24 28v6M18 35h12M17 15h-4c0 4 2 6 4 6M31 15h4c0 4-2 6-4 6"
          stroke="#facc15"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // Recovery / Cryo / Social / Charity / Camp
  if (
    lower.includes("cryo") ||
    lower.includes("bbq") ||
    lower.includes("charity") ||
    lower.includes("mentoring") ||
    lower.includes("camp")
  ) {
    return (
      <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
        <rect
          width="48"
          height="48"
          rx="10"
          className="fill-teal-950/90 stroke-teal-500/40"
          strokeWidth="1.5"
        />
        <path
          d="M24 35s-11-6.8-11-14.5A6.5 6.5 0 0 1 24 15a6.5 6.5 0 0 1 11 5.5C35 28.2 24 35 24 35z"
          stroke="#2dd4bf"
          strokeWidth="2.2"
          fill="#14b8a6"
          fillOpacity="0.25"
        />
      </svg>
    );
  }

  // Default Rugby Ball / Tactical Phase Play
  return (
    <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
      <rect
        width="48"
        height="48"
        rx="10"
        className="fill-slate-800 stroke-sky-500/40"
        strokeWidth="1.5"
      />
      <ellipse
        cx="24"
        cy="24"
        rx="13"
        ry="8"
        transform="rotate(-30 24 24)"
        stroke="#38bdf8"
        strokeWidth="2.2"
      />
      <path
        d="M19 27l10-6M21 23l2 3M24 21l2 3M27 19l2 3"
        stroke="#f8fafc"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <text x="24" y="42" textAnchor="middle" fontSize="7" className="fill-slate-400 font-bold">
        {level.toUpperCase()}
      </text>
    </svg>
  );
}
