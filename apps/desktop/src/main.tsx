import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { CircleAlert, Loader2, X } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { createRoot } from "react-dom/client";
import { useWorkspace } from "./app/controller.js";
import { desktopHotkeys } from "./app/hotkeys.js";
import { useDesktopSession, type WorkspaceSession } from "./app/use-desktop-session.js";
import { Dialog } from "./components/dialog.js";
import { IdentityGate } from "./features/onboarding/identity.js";
import { FirstRunOnboarding } from "./features/onboarding/onboarding.js";
import { ProjectChanges } from "./features/workbench/changes.js";
import { CommandPalette } from "./features/workbench/command-palette.js";
import { Composer } from "./features/workbench/composer.js";
import { Header } from "./features/workbench/header.js";
import { Inspector } from "./features/workbench/inspector.js";
import { Sidebar } from "./features/workbench/sidebar.js";
import { Tasks } from "./features/workbench/tasks.js";
import { useShells } from "./features/workbench/terminal.js";
import { Transcript } from "./features/workbench/transcript.js";
import { preferred, savePreference } from "./i18n/index.js";
import "./styles/style.css";
import "./styles/surfaces.css";
import "./styles/workbench.css";
import "./styles/files.css";
import mark from "./kipivo.svg";

const Settings = lazy(async () => ({
  default: (await import("./features/settings/settings.js")).Settings,
}));

function Application() {
  const session = useDesktopSession();
  const {
    state,
    preferences: { locale, t },
  } = session;
  const failure = session.failure && t.errors[session.failure];
  if (!state)
    return (
      <div className="startup drag">
        <img src={mark} alt="Kipivo" />
        {failure ? (
          <>
            <p role="alert">{failure}</p>
            <button className="secondary" onClick={() => void session.load()}>
              {t.retry}
            </button>
          </>
        ) : (
          <span className="startup-spinner" role="status" aria-label={t.working}>
            <Loader2 className="spin" />
          </span>
        )}
      </div>
    );
  return (
    <IdentityGate
      viewer={state.account}
      t={t}
      locale={locale}
      busy={session.busy}
      failure={failure}
      account={session.account}
      cancelLogin={session.cancelLogin}
    >
      <HotkeysProvider appHotkeys={desktopHotkeys} defaultOptions={{ hotkey: { target: window } }}>
        <Workbench session={{ ...session, state }} />
      </HotkeysProvider>
    </IdentityGate>
  );
}

function Workbench({ session }: { session: WorkspaceSession }) {
  const app = useWorkspace(session);
  const [onboardingDone, setOnboardingDone] = useState(() => preferred("onboarding-v1") === "done");
  const shells = useShells(app);
  const { state, t, failure, pending } = app;
  const empty = !state.messages.length && !pending;
  const showOnboarding = !onboardingDone && empty;
  const completeOnboarding = () => {
    savePreference("onboarding-v1", "done");
    setOnboardingDone(true);
  };
  return (
    <div
      key={state.account.epoch}
      className={`${app.showSide ? "layout" : "layout collapsed"}${app.showInspector ? " inspector-open" : ""}`}
    >
      {app.showSide && <Sidebar app={app} />}
      <main>
        <Header app={app} terminal={shells.button} />
        {empty ? (
          <div className="welcome">
            <div className="welcome-block">
              <div className="greeting">
                <img src={mark} alt="Kipivo" />
                <h1>{t.greeting}</h1>
              </div>
              {showOnboarding && <FirstRunOnboarding app={app} complete={completeOnboarding} />}
              <Composer app={app} empty showIdeas={!showOnboarding} />
            </div>
          </div>
        ) : (
          <>
            <Transcript app={app} />
            <Composer app={app} empty={false} />
          </>
        )}
        {shells.dock}
        {!!failure && !app.panel && (
          <div className="notice" role="alert">
            <CircleAlert />
            {failure}
            <button className="icon small" aria-label={t.close} onClick={() => app.fail(undefined)}>
              <X />
            </button>
          </div>
        )}
      </main>
      {app.showInspector && <Inspector app={app} />}
      {app.incoming !== undefined && (
        <Dialog
          compact
          title={t.draftChoice}
          closeLabel={t.close}
          close={() => app.resolvePrompt("cancel")}
        >
          <div className="modal-body stack">
            <p>{t.draftChoiceHint}</p>
            <div className="buttons draft-options">
              <button className="secondary" onClick={() => app.resolvePrompt("cancel")}>
                {t.cancel}
              </button>
              <button
                className="secondary danger-text"
                data-test="replace-draft"
                onClick={() => app.resolvePrompt("replace")}
              >
                {t.replaceDraft}
              </button>
              <button
                className="primary"
                data-test="append-draft"
                onClick={() => app.resolvePrompt("append")}
              >
                {t.appendDraft}
              </button>
            </div>
          </div>
        </Dialog>
      )}
      {app.paletteOpen && <CommandPalette app={app} close={app.closePalette} />}
      {app.overlay === "changes" && <ProjectChanges app={app} close={app.closeOverlay} />}
      {(app.overlay === "tasks" || app.overlay === "notifications") && (
        <Tasks app={app} close={app.closeOverlay} />
      )}
      {app.panel && (
        <Suspense fallback={null}>
          <Settings app={app} />
        </Suspense>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Application />);
