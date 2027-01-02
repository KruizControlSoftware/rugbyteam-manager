import { CheckIcon } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { TextHint, useTooltipDelay } from "./tooltip";

export function AppMenu({
  trigger,
  align = "end",
  children,
}: {
  trigger: ReactElement;
  align?: "start" | "end";
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const control = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const button = control.current;
    if (!open || !button) {
      return;
    }
    // A portal outlives its trigger's mobile layout when the viewport widens.
    const resize = new ResizeObserver(() => {
      if (!button.getClientRects().length) {
        setOpen(false);
      }
    });
    resize.observe(button);
    return () => resize.disconnect();
  }, [open]);

  // Outside clicks dismiss the menu and can activate the next control in one tap.
  return (
    <DropdownMenu.Root modal={false} open={open} onOpenChange={setOpen}>
      <DropdownMenu.Trigger ref={control} asChild>
        {trigger}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align={align}
          sideOffset={6}
          collisionPadding={8}
          onKeyDown={(event) => {
            // An open hint handles Escape first. Dismiss its menu in the same keystroke.
            if (event.key === "Escape") {
              setOpen(false);
            }
          }}
          className="z-[70] max-h-[var(--radix-dropdown-menu-content-available-height)] w-max max-w-[calc(100vw-1rem)] min-w-[min(10rem,calc(100vw-1rem))] overflow-y-auto rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-100 shadow-xl"
        >
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function AppMenuSeparator() {
  return <DropdownMenu.Separator className="my-1 h-px bg-slate-600" />;
}

export function AppMenuItem({ children, hint }: { children: ReactElement; hint?: string }) {
  const [showHint, setShowHint] = useState(false);
  const hover = useTooltipDelay(Boolean(hint));
  const pointerFocus = useRef(false);
  function hideHint() {
    pointerFocus.current = false;
    hover.cancel();
    setShowHint(false);
  }

  return (
    <TextHint text={hint} open={showHint} side="left">
      <DropdownMenu.Item
        asChild
        onPointerMove={(event) => {
          // Radix focuses the item during pointer movement, even without a click.
          if (hint && event.pointerType !== "touch" && !showHint) {
            pointerFocus.current = true;
            hover.schedule(() => setShowHint(true));
          }
        }}
        onPointerLeave={hideHint}
        onBlur={hideHint}
        onFocus={() => {
          if (hint && !pointerFocus.current) {
            setShowHint(true);
          }
        }}
        className="flex min-h-11 w-full cursor-pointer items-center rounded-md px-3 py-2 text-left text-sm font-medium no-underline outline-none data-[highlighted]:bg-slate-700 aria-[current=page]:bg-sky-900 aria-[current=page]:text-sky-100"
      >
        {children}
      </DropdownMenu.Item>
    </TextHint>
  );
}

const choiceStyle =
  "flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2 text-sm wrap-anywhere outline-none select-none data-[highlighted]:bg-sky-800";

export function AppMenuCheckboxItem({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <DropdownMenu.CheckboxItem
      checked={checked}
      onSelect={(event) => event.preventDefault()}
      onCheckedChange={onChange}
      className={choiceStyle}
    >
      <span className="flex size-4 items-center justify-center rounded border border-slate-400">
        <DropdownMenu.ItemIndicator>
          <CheckIcon aria-hidden className="size-3.5" />
        </DropdownMenu.ItemIndicator>
      </span>
      {label}
    </DropdownMenu.CheckboxItem>
  );
}

export function AppMenuRadioGroup({
  options,
  value,
  onValueChange,
}: {
  options: ReadonlyArray<{ value: string; label: string; hint?: string }>;
  value: string;
  onValueChange: (value: string) => void;
}) {
  return (
    <DropdownMenu.RadioGroup value={value} onValueChange={onValueChange}>
      {options.map(({ value, label, hint }) => (
        <DropdownMenu.RadioItem
          key={value}
          value={value}
          className={choiceStyle}
          aria-description={hint}
          data-slot="select-item"
        >
          <span className="size-4">
            <DropdownMenu.ItemIndicator>
              <CheckIcon aria-hidden className="size-4" />
            </DropdownMenu.ItemIndicator>
          </span>
          {label}
        </DropdownMenu.RadioItem>
      ))}
    </DropdownMenu.RadioGroup>
  );
}
