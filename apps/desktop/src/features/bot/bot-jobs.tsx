import { JobBoard } from "./bot-job-board";
import { type CoreRpcClient } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import type { Bot, BotJob } from "@kipivo/protocol/domain";
import { Alert, Button } from "@kipivo/ui/web";
import { useEffect, useState } from "react";

import { scopeOf as scope } from "./bot-panel";
import { JobForm } from "./job-form";
import { JobDetail } from "./job-detail";

export type BotJobsProps = {
  initialJobId?: string;
  rpc: CoreRpcClient;
  bot: Bot;
  threadId?: string;
  onRun: (id: string) => void;
  onOpen: (botId: string, threadId: string) => void;
};
export function BotJobsPane({ rpc, bot, threadId, onRun, onOpen, initialJobId }: BotJobsProps) {
  const t = useTranslations();
  const [jobs, setJobs] = useState<BotJob[]>([]);
  const [bots, setBots] = useState<Bot[]>([]);
  const [selected, setSelected] = useState<string | undefined>(initialJobId);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<BotJob>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const job = jobs.find((j) => j.id === selected);
  useEffect(() => {
    let live = true,
      loading = false;
    async function refresh() {
      if (loading) return;
      loading = true;
      try {
        const [all, items] = await Promise.all([rpc.bots.list({}), rpc.botJobs.list(scope(bot))]);
        if (live) {
          setJobs(items);
          setBots(all.filter((b) => !b.disabled));
        }
      } catch {
        if (live) setError(true);
      } finally {
        loading = false;
      }
    }
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [bot, rpc, revision]);
  async function submit(operation: Promise<BotJob>) {
    setBusy(true);
    setError(false);
    try {
      const updated = await operation;
      setJobs((prev) => [updated, ...prev.filter((j) => j.id !== updated.id)]);
      setCreating(false);
      setEditing(undefined);
      setSelected(updated.id);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
      setRevision((n) => n + 1);
    }
  }
  return (
    <section
      className={
        "mx-auto w-full space-y-4 overflow-auto p-6 text-sm " +
        (creating || job ? "max-w-2xl" : "max-w-6xl")
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">
          {t(creating || job ? "jobs.title" : "jobs.board")} · {bot.name}
        </h2>
        {creating || job ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setSelected(editing?.id);
              setCreating(false);
              setEditing(undefined);
            }}
          >
            {t("jobs.back")}
          </Button>
        ) : (
          <Button size="sm" disabled={!bots.length} onClick={() => setCreating(true)}>
            {t("jobs.new")}
          </Button>
        )}
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">{t("jobs.intro")}</p>
      {error && (
        <Alert tone="error" className="text-xs">
          {t("jobs.error")}
        </Alert>
      )}
      {creating ? (
        editing && editing.version !== job?.version ? (
          <Alert tone="error" className="text-xs">
            {t("jobs.stale")}
          </Alert>
        ) : (
          <JobForm
            editing={editing}
            plan={(request) => void submit(rpc.botJobs.plan(request))}
            rpc={rpc}
            bots={bots}
            bot={bot}
            threadId={threadId}
            busy={busy}
            cancel={() => {
              setCreating(false);
              setEditing(undefined);
            }}
            save={(draft) =>
              void submit(
                editing
                  ? rpc.botJobs.revise({
                      ...scope(bot),
                      id: editing.id,
                      version: editing.version,
                      confirmDigest: editing.digest,
                      steps: draft.steps,
                      parallelism: draft.parallelism,
                      reviewAt: draft.reviewAt,
                    })
                  : rpc.botJobs.create(draft),
              )
            }
          />
        )
      ) : job ? (
        <JobDetail
          rpc={rpc}
          key={job.id}
          job={job}
          edit={() => {
            setEditing(job);
            setCreating(true);
            setError(false);
          }}
          onRun={onRun}
          onOpen={onOpen}
          busy={busy}
          submit={(input) => void submit(rpc.botJobs.act(input))}
        />
      ) : (
        <JobBoard jobs={jobs} open={setSelected} />
      )}
    </section>
  );
}
