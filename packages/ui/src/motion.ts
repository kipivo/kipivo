import { domAnimation, LazyMotion, MotionConfig } from "motion/react";
import { createElement, type ReactNode } from "react";

export { AnimatePresence, useReducedMotion } from "motion/react";
export * as m from "motion/react-m";

export const easeOut = [0.16, 1, 0.3, 1] as const;
export const snappySpring = { type: "spring", visualDuration: 0.18, bounce: 0 } as const;

export function MotionRoot({ children }: { children: ReactNode }) {
  return createElement(
    LazyMotion,
    { features: domAnimation, strict: true },
    createElement(MotionConfig, { reducedMotion: "user" }, children),
  );
}
