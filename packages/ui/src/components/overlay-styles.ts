export const overlaySurface = [
  "rounded-panel border border-border bg-popover text-popover-foreground",
  "shadow-[inset_0_1px_rgb(255_255_255/12%),0_16px_36px_-12px_rgb(0_0_0/35%),0_3px_10px_-4px_rgb(0_0_0/22%)]",
];

const fadeIn = "motion-safe:data-starting-style:opacity-0";
const fadeOut = "motion-safe:data-ending-style:opacity-0";
const popupTransition =
  "motion-safe:transition-[opacity,transform] motion-safe:ease-[ease-out,var(--ease-overlay)]";

export const anchoredMotion = [
  popupTransition,
  fadeIn,
  fadeOut,
  "motion-safe:origin-[var(--transform-origin,center)] motion-safe:duration-[140ms,170ms]",
  "data-[side=top]:[--kip-overlay-y:4px] data-[side=left]:[--kip-overlay-x:4px] data-[side=right]:[--kip-overlay-x:-4px]",
  "[&:is([data-side=left],[data-side=right])]:[--kip-overlay-y:0px]",
  "motion-safe:[&:is([data-starting-style],[data-ending-style])]:transform-[translate(var(--kip-overlay-x,0px),var(--kip-overlay-y,-4px))_scale(var(--kip-overlay-scale,0.975))]",
  "motion-safe:data-ending-style:duration-110",
];

export const dialogPopupMotion = [
  popupTransition,
  fadeIn,
  fadeOut,
  "motion-safe:duration-[160ms,190ms] motion-safe:data-ending-style:duration-130",
  "motion-safe:data-starting-style:transform-[translateY(8px)_scale(0.975)]",
  "motion-safe:data-ending-style:transform-[scale(0.985)]",
];

export const commandPopupMotion = [
  popupTransition,
  fadeIn,
  "motion-safe:duration-[150ms,180ms]",
  "motion-safe:data-starting-style:transform-[translateY(-6px)_scale(0.985)]",
];

export const dialogBackdrop = [
  "fixed inset-0 z-50 bg-black/55",
  "motion-safe:transition-opacity motion-safe:duration-160 motion-safe:ease-out",
  fadeIn,
  fadeOut,
].join(" ");
