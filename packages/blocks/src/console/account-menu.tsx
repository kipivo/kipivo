import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import {
  Avatar,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@kipivo/ui";
import { useState } from "react";
import { useHost } from "../host";
import { appearanceLabels, appearanceThemes, saveTheme, useAppearanceTheme } from "./appearance";
import { SidebarIcon } from "./sidebar-icon";

export function AccountMenu({ compact = false }: { compact?: boolean }) {
  const { account, signOut } = useHost();
  const { t } = useLocale();
  const theme = useAppearanceTheme();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState(false);
  const name = account?.name || account?.email || t(m.consoleAccount);
  const email = account?.email && account.email !== name ? account.email : undefined;
  const avatar = account ? Array.from(name)[0]?.toUpperCase() : <SidebarIcon name="account" />;

  function handleSignOut() {
    if (!signOut || signingOut) return;
    setSigningOut(true);
    setSignOutError(false);
    void Promise.resolve()
      .then(signOut)
      .then(
        () => setSigningOut(false),
        () => {
          setSigningOut(false);
          setSignOutError(true);
        },
      );
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={t(m.consoleAccount)}
          title={compact ? name : undefined}
          className={`flex min-w-0 items-center rounded-[10px] border border-border bg-card text-left shadow-xs transition-[background-color,border-color,box-shadow] duration-150 hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
            compact ? "mx-auto size-9 justify-center p-0" : "w-full gap-2.5 px-2 py-1.5"
          }`}
        >
          <Avatar
            aria-hidden
            className="size-7 rounded-control bg-sidebar-primary text-sidebar-primary-foreground"
            fallback={avatar}
          />
          {!compact && (
            <>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-foreground">{name}</p>
                {email && <p className="truncate text-[11px] text-muted-foreground">{email}</p>}
              </div>
              <span aria-hidden className="shrink-0 text-muted-foreground">
                <SidebarIcon name="chevrons" />
              </span>
            </>
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side={compact ? "right" : "top"}
          align="end"
          sideOffset={8}
          className="w-56"
        >
          <div className="flex items-center gap-2.5 px-2 py-2">
            <Avatar
              aria-hidden
              className="size-8 rounded-control bg-sidebar-primary text-sidebar-primary-foreground"
              fallback={avatar}
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-foreground">{name}</p>
              {email && <p className="truncate text-xs text-muted-foreground">{email}</p>}
            </div>
          </div>
          <DropdownMenuSeparator className="my-1" />
          <DropdownMenuGroup>
            <DropdownMenuLabel>{t(m.appearance)}</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={theme} onValueChange={saveTheme}>
              {appearanceThemes.map((value) => (
                <DropdownMenuRadioItem key={value} value={value} closeOnClick>
                  {t(appearanceLabels[value])}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
          {signOut && (
            <>
              <DropdownMenuSeparator className="my-1" />
              <DropdownMenuItem
                disabled={signingOut}
                className="text-destructive data-highlighted:bg-destructive/10 data-highlighted:text-destructive"
                onClick={handleSignOut}
              >
                <SidebarIcon name="logout" />
                <span>{t(m.consoleSignOut)}</span>
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {signOutError && (
        <p role="alert" className="px-1 text-xs wrap-anywhere text-destructive">
          {t(m.consoleSignOutFailed)}
        </p>
      )}
    </>
  );
}
