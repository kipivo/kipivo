import * as m from "@kipivo/i18n/messages";
import { type RunTimelineEntry, useLocale } from "@kipivo/i18n";
import { timelineToolGroup } from "@kipivo/i18n/messages";
import { ScrollArea } from "@kipivo/ui";
import { ToolCallGroup } from "@kipivo/ui/components/agent";
import { useMemo, useState } from "react";
import { useVirtualRows, virtualRowThreshold, type VirtualRowWindow } from "../virtual-rows";
import { TimelineEvent, timelineRowClass, type TimelineRowProps } from "./timeline-event";

type Segment =
  | { kind: "single"; event: RunTimelineEntry; seq: number }
  | { kind: "tool-group"; events: RunTimelineEntry[]; seq: number };

function segmentTimeline(entries: readonly RunTimelineEntry[]) {
  const segments: Segment[] = [];
  let buffer: RunTimelineEntry[] = [];
  const single = (event: RunTimelineEntry) =>
    segments.push({ kind: "single", event, seq: event.seq });
  const flush = () => {
    if (buffer.length >= 4) {
      segments.push({ kind: "tool-group", events: buffer, seq: buffer[0]!.seq });
    } else buffer.forEach(single);
    buffer = [];
  };
  for (const event of entries) {
    if (
      event.category === "tool" &&
      event.kind === "tool.completed" &&
      event.status !== "failed" &&
      event.status !== "error"
    ) {
      buffer.push(event);
    } else {
      flush();
      single(event);
    }
  }
  flush();
  return segments;
}

export function alreadyInAgentMessage(output?: string, agentMessage?: string) {
  const normalize = (text?: string) => text?.normalize().replace(/\s+/gu, " ").trim() ?? "";
  const summary = normalize(output);
  return summary.length > 0 && normalize(agentMessage).includes(summary);
}

function Spacer({ height }: { height: number }) {
  return height ? <li role="presentation" aria-hidden="true" style={{ height }} /> : null;
}

function rowProps(
  rows: VirtualRowWindow,
  index: number,
  count: number,
): TimelineRowProps | undefined {
  if (!rows.measureRow) return undefined;
  return {
    ref: rows.measureRow,
    "data-index": index,
    "aria-posinset": index + 1,
    "aria-setsize": count,
  };
}

export function TimelineSteps({
  entries,
  finalAgentMessage,
  collapseFinalMessage = false,
  headSha,
  active,
}: {
  entries: readonly RunTimelineEntry[];
  finalAgentMessage?: string;
  collapseFinalMessage?: boolean;
  headSha: string | null;
  active: boolean;
}) {
  const { t } = useLocale();
  const segments = useMemo(() => segmentTimeline(entries), [entries]);
  const keys = useMemo(() => segments.map(({ seq }) => seq), [segments]);
  const [expansion] = useState(() => new Map<number, boolean>());
  const [groupExpansion] = useState(() => new Map<number, boolean>());
  const virtual = entries.length > virtualRowThreshold;
  const rows = useVirtualRows<HTMLOListElement>({
    keys,
    estimate: 60,
    virtual,
    followEnd: true,
    startAtEnd: active,
  });
  return (
    <ScrollArea
      label={t(m.timelineTitle)}
      orientation="vertical"
      className="max-h-[min(36rem,calc(100dvh-18rem))] [overflow-anchor:none]"
      viewportRef={rows.viewport}
      onViewportScroll={rows.onScroll}
    >
      <ol role="list" className="ml-1" ref={rows.content}>
        <Spacer height={rows.before} />
        {segments.slice(rows.start, rows.end).map((segment, index) => {
          const row = rowProps(rows, rows.start + index, segments.length);
          return segment.kind === "tool-group" ? (
            <ToolGroup
              key={segment.seq}
              events={segment.events}
              row={row}
              expansion={expansion}
              groupExpansion={groupExpansion}
              lazy={virtual}
            />
          ) : (
            <TimelineEvent
              key={segment.seq}
              event={segment.event}
              row={row}
              expansion={expansion}
              collapseOutput={
                collapseFinalMessage &&
                segment.event.kind === "agent.message" &&
                alreadyInAgentMessage(segment.event.output, finalAgentMessage)
              }
              hideOutput={
                segment.event.kind === "executor.completed" &&
                alreadyInAgentMessage(segment.event.output, finalAgentMessage)
              }
              headSha={segment.event.kind === "executor.completed" ? headSha : undefined}
            />
          );
        })}
        <Spacer height={rows.after} />
      </ol>
    </ScrollArea>
  );
}

function ToolGroup({
  events,
  row,
  expansion,
  groupExpansion,
  lazy,
}: {
  events: readonly RunTimelineEntry[];
  row?: TimelineRowProps;
  expansion: Map<number, boolean>;
  groupExpansion: Map<number, boolean>;
  lazy: boolean;
}) {
  const { t } = useLocale();
  const seq = events[0]!.seq;
  const [open, setOpen] = useState(() => groupExpansion.get(seq) ?? false);
  const label = t(timelineToolGroup, { count: events.length });
  return (
    <li className={timelineRowClass} {...row}>
      <span
        aria-hidden="true"
        className="absolute top-4 -left-[5px] size-2.5 rounded-full border-2 border-card bg-info"
      />
      <ToolCallGroup
        label={label}
        defaultOpen={open}
        onToggle={({ currentTarget, target }) => {
          if (currentTarget !== target) return;
          groupExpansion.set(seq, currentTarget.open);
          setOpen(currentTarget.open);
        }}
      >
        {(open || !lazy) &&
          (lazy && events.length > 20 ? (
            <ToolGroupSteps events={events} label={label} expansion={expansion} />
          ) : (
            <ol role="list" className="ml-1">
              {events.map((event) => (
                <TimelineEvent key={event.seq} event={event} expansion={expansion} />
              ))}
            </ol>
          ))}
      </ToolCallGroup>
    </li>
  );
}

function ToolGroupSteps({
  events,
  label,
  expansion,
}: {
  events: readonly RunTimelineEntry[];
  label: string;
  expansion: Map<number, boolean>;
}) {
  const keys = useMemo(() => events.map(({ seq }) => seq), [events]);
  const rows = useVirtualRows({ keys, estimate: 50, virtual: true });
  return (
    <ScrollArea
      label={label}
      orientation="vertical"
      className="max-h-[20rem] [overflow-anchor:none]"
      viewportRef={rows.viewport}
    >
      <ol role="list" className="ml-1">
        <Spacer height={rows.before} />
        {events.slice(rows.start, rows.end).map((event, index) => (
          <TimelineEvent
            key={event.seq}
            event={event}
            expansion={expansion}
            row={rowProps(rows, rows.start + index, events.length)}
          />
        ))}
        <Spacer height={rows.after} />
      </ol>
    </ScrollArea>
  );
}
