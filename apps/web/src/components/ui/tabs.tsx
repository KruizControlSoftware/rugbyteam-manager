import * as React from "react";
import { cva } from "class-variance-authority";
import type { VariantProps } from "class-variance-authority";
import { cn } from "cn";
import { Tabs as TabsPrimitive } from "radix-ui";

function Tabs({
  className,
  orientation = "horizontal",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      data-orientation={orientation}
      orientation={orientation}
      className={cn(
        "group/tabs flex min-w-0 gap-0 data-[orientation=horizontal]:flex-col",
        className,
      )}
      {...props}
    />
  );
}

const tabsListVariants = cva(
  "group/tabs-list flex min-w-0 items-stretch gap-0.5 border-sky-400/70 text-blue-100 data-[orientation=horizontal]:border-b data-[orientation=vertical]:flex-col data-[orientation=vertical]:border-r sm:gap-1",
  {
    variants: {
      variant: {
        default: "",
        line: "bg-transparent",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function TabsList({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List> & VariantProps<typeof tabsListVariants>) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(tabsListVariants({ variant }), className)}
      {...props}
    />
  );
}

function TabsTrigger({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(
        "relative inline-flex min-h-11 min-w-0 flex-auto items-center justify-center gap-1.5 px-1 py-2 text-center text-xs leading-tight font-medium text-blue-100 transition-colors hover:border-sky-300 hover:bg-blue-900 focus-visible:z-10 focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-sky-200 disabled:pointer-events-none disabled:opacity-50 sm:min-h-10 sm:flex-none sm:px-5 sm:text-sm",
        "border border-blue-700 bg-blue-950 data-[orientation=horizontal]:rounded-t-lg data-[orientation=horizontal]:border-b-0 data-[orientation=vertical]:rounded-l-lg data-[orientation=vertical]:border-r-0",
        "data-[state=active]:border-sky-400 data-[state=active]:bg-blue-800 data-[state=active]:font-semibold data-[state=active]:text-white",
        "data-[orientation=horizontal]:data-[state=active]:-mb-px data-[orientation=horizontal]:data-[state=active]:shadow-[inset_0_3px_0_var(--color-sky-300)] data-[orientation=vertical]:data-[state=active]:-mr-px data-[orientation=vertical]:data-[state=active]:shadow-[inset_3px_0_0_var(--color-sky-300)]",
        "group-data-[variant=line]/tabs-list:rounded-none group-data-[variant=line]/tabs-list:border-transparent group-data-[variant=line]/tabs-list:bg-transparent",
        className,
      )}
      {...props}
    />
  );
}

function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn(
        "min-w-0 flex-1 outline-none",
        "data-[orientation=horizontal]:rounded-t-none data-[orientation=horizontal]:[&>:first-child:is([data-slot=card],.bg-card)]:rounded-t-none",
        className,
      )}
      {...props}
    />
  );
}

export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants };
