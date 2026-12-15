import { Toaster as Sonner } from "sonner";

export { toast } from "sonner";

export function Toaster() {
  return (
    <Sonner
      position="top-center"
      customAriaLabel="操作提示"
      offset={12}
      mobileOffset={{ top: 10, left: 0, right: 0 }}
      gap={8}
      expand
      visibleToasts={2}
      duration={3000}
      closeButton
      toastOptions={{
        unstyled: true,
        closeButtonAriaLabel: "关闭提示",
        classNames: {
          toast:
            "inset-x-0 mx-auto flex w-max! max-w-[min(356px,calc(100vw-24px))] items-center gap-2 rounded-2xl border border-line bg-surface py-1.5 pr-1.5 pl-3.5 font-sans text-[13px] leading-5 text-ink shadow-lg",
          title: "font-medium",
          description: "text-secondary",
          icon: "shrink-0",
          success: "[&_[data-icon]]:text-emerald-700 dark:[&_[data-icon]]:text-emerald-400",
          warning: "[&_[data-icon]]:text-accent",
          error: "[&_[data-icon]]:text-accent",
          closeButton:
            "order-last ml-auto grid size-6 shrink-0 cursor-pointer place-items-center rounded-full text-secondary hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent",
        },
      }}
    />
  );
}
