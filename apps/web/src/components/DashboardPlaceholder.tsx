import { ViewTitle } from "./ui/view-title";

const pages = {
  account: {
    title: "Account",
    description: "Account settings are still to be discussed.",
  },
  messages: {
    title: "Message Center",
    description: "Mail and message features are still to be discussed.",
  },
  preferences: {
    title: "Preferences",
    description: "Your game preferences will appear here.",
  },
  wiki: {
    title: "Wiki",
    description: "Guides to the game’s rules and mechanics will appear here.",
  },
  support: {
    title: "Support",
    description: "The support request form is not available yet.",
  },
};

export function DashboardPlaceholder({ view }: { view: keyof typeof pages }) {
  const { title, description } = pages[view];
  return (
    <main className="mx-auto min-h-[calc(100vh-3.5rem)] max-w-7xl p-4 sm:p-6">
      <ViewTitle description={description}>{title}</ViewTitle>
    </main>
  );
}
