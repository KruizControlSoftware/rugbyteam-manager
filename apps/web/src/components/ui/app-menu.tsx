import { DropdownMenu } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";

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
          className="z-[70] max-h-[var(--radix-dropdown-menu-content-available-height)] w-max max-w-[calc(100vw-1rem)] min-w-40 overflow-y-auto rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-100 shadow-xl"
        >
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function AppMenuItem({ children }: { children: ReactElement }) {
  return (
    <DropdownMenu.Item
      asChild
      className="flex min-h-11 w-full cursor-pointer items-center rounded-md px-3 py-2 text-left text-sm font-medium no-underline outline-none data-[highlighted]:bg-slate-700 aria-[current=page]:bg-sky-900 aria-[current=page]:text-sky-100"
    >
      {children}
    </DropdownMenu.Item>
  );
}
