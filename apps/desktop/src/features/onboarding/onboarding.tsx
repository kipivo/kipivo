import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  CodeXml,
  FileText,
  FolderOpen,
  LockKeyhole,
  Play,
  Plug,
  ShieldCheck,
  SkipForward,
  SquarePen,
} from "lucide-react";
import { useEffect, useState } from "react";
import { assistantCopyKeys, assistantIds } from "../../app/assistant-presets.js";
import type { Workspace, WorkMode } from "../../app/controller.js";

type OnboardingStep = 1 | 2 | 3;

export function FirstRunOnboarding({ app, complete }: { app: Workspace; complete: () => void }) {
  const { state: s, t, busy } = app;
  const [step, setStep] = useState<OnboardingStep>(s.project ? 2 : 1);

  useEffect(() => {
    if (!s.project) setStep(1);
    else setStep((current) => (current === 1 ? 2 : current));
  }, [s.project]);

  const modes: { id: WorkMode; icon: typeof LockKeyhole; label: string; hint: string }[] = [
    { id: "ask", icon: LockKeyhole, label: t.workModeAsk, hint: t.workModeAskHint },
    { id: "review", icon: SquarePen, label: t.workModeReview, hint: t.workModeReviewHint },
    { id: "auto", icon: ShieldCheck, label: t.workModeAuto, hint: t.workModeAutoHint },
  ];

  return (
    <section className="onboarding-card" aria-label={t.onboardingTitle}>
      <div className="onboarding-head">
        <div>
          <span className="onboarding-eyebrow">{t.onboardingEyebrow}</span>
          <h2>{t.onboardingTitle}</h2>
          <p>{t.onboardingHint}</p>
        </div>
        <button type="button" className="onboarding-skip" disabled={busy} onClick={complete}>
          <SkipForward />
          {t.onboardingSkip}
        </button>
      </div>

      <div className="onboarding-progress" aria-label={`${t.onboardingStep} ${step} / 3`}>
        {[1, 2, 3].map((item) => (
          <span key={item} data-active={item === step} data-done={item < step}>
            {item < step ? <Check /> : item}
          </span>
        ))}
      </div>

      {step === 1 && (
        <div className="onboarding-step-body">
          <div className="onboarding-icon">
            <FolderOpen />
          </div>
          <div>
            <h3>{t.onboardingProjectTitle}</h3>
            <p>{t.onboardingProjectHint}</p>
          </div>
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => {
              if (s.project) setStep(2);
              else void app.choose();
            }}
          >
            <FolderOpen />
            {s.project ? t.onboardingNext : t.openProject}
            <ArrowRight />
          </button>
        </div>
      )}

      {step === 2 && (
        <div className="onboarding-step-body onboarding-assistants">
          <div className="onboarding-icon">
            <Bot />
          </div>
          <div className="onboarding-copy">
            <h3>{t.onboardingAssistantTitle}</h3>
            <p>{t.onboardingAssistantHint}</p>
          </div>
          <div className="onboarding-assistant-grid">
            {assistantIds.map((id) => {
              const Icon = id === "project" ? Bot : id === "code" ? CodeXml : Play;
              const copy = assistantCopyKeys[id];
              return (
                <button
                  type="button"
                  key={id}
                  className="onboarding-assistant"
                  aria-pressed={app.assistantId === id}
                  disabled={busy}
                  onClick={() => app.selectAssistant(id)}
                >
                  <Icon />
                  <span>
                    <strong>{t[copy.label]}</strong>
                    <small>{t[copy.hint]}</small>
                  </span>
                  {app.assistantId === id && <Check />}
                </button>
              );
            })}
          </div>
          <div className="onboarding-actions">
            <button type="button" className="secondary" disabled={busy} onClick={() => setStep(1)}>
              <ArrowLeft />
              {t.onboardingBack}
            </button>
            {!app.modelAvailable && (
              <button
                type="button"
                className="secondary"
                data-test="setup-tools"
                disabled={busy}
                onClick={() => app.openPanel("agent")}
              >
                <Plug />
                {t.localTools}
              </button>
            )}
            {app.modelAvailable ? (
              <button type="button" className="primary" disabled={busy} onClick={() => setStep(3)}>
                {t.onboardingNext}
                <ArrowRight />
              </button>
            ) : (
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => app.openPanel("models")}
              >
                <CodeXml />
                {t.connect}
              </button>
            )}
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="onboarding-step-body onboarding-modes">
          <div className="onboarding-icon">
            <ShieldCheck />
          </div>
          <div className="onboarding-copy">
            <h3>{t.onboardingModeTitle}</h3>
            <p>{t.onboardingModeHint}</p>
          </div>
          <div className="onboarding-mode-grid">
            {modes.map((mode) => {
              const Icon = mode.icon;
              const selected = s.allowWrite
                ? mode.id === "auto"
                : mode.id === "review"
                  ? app.patch
                  : !app.patch;
              return (
                <button
                  type="button"
                  key={mode.id}
                  className="onboarding-mode"
                  aria-pressed={selected}
                  onClick={() => void app.setWorkMode(mode.id)}
                >
                  <Icon />
                  <span>
                    <strong>{mode.label}</strong>
                    <small>{mode.hint}</small>
                  </span>
                  {selected && <Check />}
                </button>
              );
            })}
          </div>
          <div className="onboarding-actions">
            <button type="button" className="secondary" disabled={busy} onClick={() => setStep(2)}>
              <ArrowLeft />
              {t.onboardingBack}
            </button>
            {s.project && (
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => {
                  complete();
                  app.projectPanel.files();
                }}
              >
                <FileText />
                {t.files.tryFile}
              </button>
            )}
            <button type="button" className="primary" disabled={busy} onClick={complete}>
              <Play />
              {t.onboardingStart}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
