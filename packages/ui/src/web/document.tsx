import type { ReactNode } from "react";
export function documentHead(appCss: string) {
  return {
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "color-scheme", content: "light dark" },
    ],
    links: [{ rel: "stylesheet", href: appCss }],
  };
}
export function AppDocument({
  locale,
  theme,
  head,
  children,
  scripts,
}: {
  locale: string;
  theme?: string;
  head: ReactNode;
  children: ReactNode;
  scripts: ReactNode;
}) {
  const concrete = theme === "light" || theme === "dark" ? theme : undefined;
  return (
    <html
      lang={locale}
      dir="ltr"
      data-theme={concrete}
      style={concrete ? { colorScheme: concrete } : undefined}
      suppressHydrationWarning
    >
      <head>{head}</head>
      <body className="min-h-screen bg-background text-foreground antialiased selection:bg-accent selection:text-accent-foreground">
        {children}
        {scripts}
      </body>
    </html>
  );
}
