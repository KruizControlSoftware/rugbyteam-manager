import type { ClassValue } from "clsx";
import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: Array<ClassValue>) {
  return twMerge(clsx(inputs));
}

export function isElement(target: EventTarget): target is Element {
  return "closest" in target && typeof target.closest === "function";
}
