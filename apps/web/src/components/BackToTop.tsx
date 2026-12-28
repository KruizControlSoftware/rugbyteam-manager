import { TextHint } from "@/components/ui/tooltip";
import { useEffect, useState } from "react";

export function shouldShowBackToTop(
  {
    scrollTop,
    scrollHeight,
    clientHeight,
  }: Pick<Element, "scrollTop" | "scrollHeight" | "clientHeight">,
  smallScreen: boolean,
) {
  const maxScroll = scrollHeight - clientHeight;
  // Scroll offsets can be fractional even though the two heights are rounded.
  return (
    maxScroll > 0 &&
    scrollTop > 0 &&
    (scrollTop >= maxScroll - 1 || (smallScreen && scrollTop >= clientHeight))
  );
}

export function BackToTop({
  focusId,
  smallOnly = false,
}: {
  focusId: string;
  smallOnly?: boolean;
}) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const smallScreen = window.matchMedia("(width < 40rem)");
    function updateVisibility() {
      setVisible(
        (!smallOnly || smallScreen.matches) &&
          shouldShowBackToTop(document.documentElement, smallScreen.matches),
      );
    }

    const observer = new ResizeObserver(updateVisibility);
    observer.observe(document.body);
    window.addEventListener("scroll", updateVisibility, { passive: true });
    window.addEventListener("resize", updateVisibility);
    updateVisibility();
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", updateVisibility);
      window.removeEventListener("resize", updateVisibility);
    };
  }, [smallOnly]);

  if (!visible) {
    return null;
  }

  return (
    <TextHint text="Back to top">
      <button
        type="button"
        aria-label="Back to top"

        className="fixed bottom-[env(safe-area-inset-bottom,0px)] left-1/2 z-20 grid h-12 w-24 -translate-x-1/2 cursor-pointer place-items-center rounded-xl opacity-20 transition-opacity hover:opacity-75 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-neutral-300 active:opacity-100"
        onClick={() => {
          document.getElementById(focusId)?.focus({ preventScroll: true });
          window.scrollTo({
            top: 0,
            behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
              ? "instant"
              : "smooth",
          });
        }}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 96 36"
          className="w-full drop-shadow-[0_2px_2px_#0009]"
        >
          <path
            d="M3 20 48 2 93 20H63V33H33V20Z"
            className="fill-neutral-300 stroke-neutral-950"
            strokeWidth="2"
            strokeLinejoin="round"
          />
        </svg>
      </button>
    </TextHint>
  );
}
