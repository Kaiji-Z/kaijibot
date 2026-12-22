import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** Class names of a component: conditional classes in, conflicting Tailwind ones resolved. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
