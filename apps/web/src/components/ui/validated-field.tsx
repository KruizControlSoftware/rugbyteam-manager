import { cloneElement, useEffect, useId, useRef, useState } from "react";
import type { AriaAttributes, ReactElement } from "react";
import { useTooltipDelay } from "./tooltip";

type ValidatedFieldProps = {
  children: ReactElement<AriaAttributes>;
  message?: string;
  attempt?: number;
  errorId?: string;
};

function ValidationTooltip({ id, message }: { id: string; message: string }) {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(false), 4000);
    return () => clearTimeout(timer);
  }, []);

  return (
    <span
      role="alert"
      id={id}
      hidden={!visible}
      className="pointer-events-none absolute bottom-full left-3 z-30 mb-6 w-max max-w-[calc(100%-0.75rem)] rounded-md bg-red-700 px-2.5 py-0.5 text-left text-xs font-medium whitespace-normal text-white shadow-lg [overflow-wrap:anywhere] after:absolute after:top-full after:left-4 after:border-4 after:border-transparent after:border-t-red-700"
    >
      {message}
    </span>
  );
}

// Keep the control mounted and its description available when the bubble times out.
// Only the bubble restarts on a new error, repeated submission or return to the field.
export function ValidatedField({ children, message, attempt = 0, errorId }: ValidatedFieldProps) {
  const generatedId = useId();
  const id = errorId ?? generatedId;
  const field = useRef<HTMLDivElement>(null);
  const [visit, setVisit] = useState(0);
  const hover = useTooltipDelay(!!message);
  function showError() {
    hover.cancel();
    setVisit((previous) => previous + 1);
  }
  // Wait for submit validation to finish rendering. Typing and hovering must never scroll.
  useEffect(() => {
    if (!attempt) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      const current = field.current;
      const form = current?.closest('form, [role="dialog"]');
      if (current && form?.querySelector("[data-field-error]") === current) {
        current.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [attempt]);
  return (
    <div
      ref={field}
      data-field-error={message ? "" : undefined}
      className="relative min-w-0 scroll-mt-24"
      onFocusCapture={message ? showError : undefined}
      onPointerDown={message ? showError : undefined}
      onPointerEnter={() => hover.schedule(showError)}
      onPointerLeave={hover.cancel}
    >
      {message
        ? cloneElement(children, {
            "aria-invalid": true,
            "aria-describedby": [children.props["aria-describedby"], id].filter(Boolean).join(" "),
          })
        : children}
      {message && (
        <ValidationTooltip key={`${attempt}-${visit}-${message}`} id={id} message={message} />
      )}
    </div>
  );
}
