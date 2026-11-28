import {
  Badge,
  Button,
  Dialog,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
  ScrollArea,
  Select,
  Separator,
  Tabs,
  Textarea,
  Tooltip,
} from "@kipivo/ui";
import { useLingui } from "@lingui/react";
import { useId, useRef, useState } from "react";

export default { title: "UI" };

const sizes = ["sm", "md", "lg"] as const;
const buttonVariants = ["primary", "secondary", "ghost"] as const;
const badgeTones = ["neutral", "info", "positive", "warning", "danger"] as const;

const messages = {
  en: {
    heading: "UI primitives",
    appearance: "Buttons and badges",
    fields: "Form fields",
    layers: "Overlays",
    layout: "Tabs, separators, and scrolling",
    primary: "Primary",
    secondary: "Secondary",
    ghost: "Ghost",
    neutral: "Neutral",
    info: "Info",
    positive: "Positive",
    warning: "Warning",
    danger: "Danger",
    disabled: "Disabled",
    input: "Input",
    textarea: "Textarea",
    select: "Select",
    choose: "Choose a project",
    atlas: "Atlas project",
    beacon: "Beacon project",
    notes: "Review notes",
    dialog: "Open dialog",
    dialogTitle: "Review draft",
    dialogDescription: "Check the draft before you send it.",
    close: "Close",
    tooltip: "Show shortcut",
    tooltipText: "Shortcut: Ctrl + K",
    popover: "Open popover",
    popoverTitle: "Run details",
    popoverDescription: "This run is waiting for review.",
    menu: "Open dropdown menu",
    menuActions: "Actions",
    inspect: "Inspect run",
    archive: "Archive run",
    pin: "Pin to sidebar",
    oldest: "Oldest first",
    newest: "Newest first",
    overview: "Overview",
    activity: "Activity",
    events: "Recent events",
    event: "Run completed",
    queue: "Queue",
    history: "History",
  },
  zh: {
    heading: "原子组件",
    appearance: "按钮与徽标",
    fields: "表单字段",
    layers: "浮层",
    layout: "标签页、分隔线与滚动区域",
    primary: "主要",
    secondary: "次要",
    ghost: "幽灵",
    neutral: "中性",
    info: "信息",
    positive: "成功",
    warning: "警告",
    danger: "危险",
    disabled: "已禁用",
    input: "输入框",
    textarea: "多行输入框",
    select: "选择器",
    choose: "选择项目",
    atlas: "Atlas 项目",
    beacon: "Beacon 项目",
    notes: "审阅备注",
    dialog: "打开对话框",
    dialogTitle: "审阅草稿",
    dialogDescription: "发送前检查草稿。",
    close: "关闭",
    tooltip: "显示快捷键",
    tooltipText: "快捷键：Ctrl + K",
    popover: "打开弹出框",
    popoverTitle: "运行详情",
    popoverDescription: "这次运行正在等待审阅。",
    menu: "打开下拉菜单",
    menuActions: "操作",
    inspect: "查看运行",
    archive: "归档运行",
    pin: "固定到侧栏",
    oldest: "最早优先",
    newest: "最新优先",
    overview: "概览",
    activity: "动态",
    events: "近期事件",
    event: "运行已完成",
    queue: "队列",
    history: "历史",
  },
};

type Copy = typeof messages.en;

function Fields({ copy }: { copy: Copy }) {
  const id = useId();
  const [project, setProject] = useState<string | null>(null);
  const items = [
    { value: "atlas", label: copy.atlas },
    { value: "beacon", label: copy.beacon },
  ];
  return (
    <div className="grid gap-4 @md/ui-primitives:grid-cols-2 @3xl/ui-primitives:grid-cols-4">
      {sizes.map((size) => (
        <div key={size} className="grid content-start gap-3">
          <label className="grid gap-1.5 text-xs font-semibold text-muted-foreground">
            {copy.input} · {size}
            <Input size={size} placeholder={copy.atlas} />
          </label>
          <Select
            id={`${id}-${size}`}
            label={`${copy.select} · ${size}`}
            items={items}
            size={size}
            value={project}
            onValueChange={setProject}
            placeholder={copy.choose}
          />
        </div>
      ))}
      <div className="grid content-start gap-3">
        <label className="grid gap-1.5 text-xs font-semibold text-muted-foreground">
          {copy.input} · {copy.disabled}
          <Input disabled value={copy.atlas} />
        </label>
        <Select
          id={`${id}-disabled`}
          label={`${copy.select} · ${copy.disabled}`}
          items={items}
          disabled
          value="atlas"
          onValueChange={setProject}
        />
      </div>
      <label className="grid gap-1.5 text-xs font-semibold text-muted-foreground @md/ui-primitives:col-span-2">
        {copy.textarea}
        <Textarea placeholder={copy.notes} />
      </label>
      <label className="grid gap-1.5 text-xs font-semibold text-muted-foreground @md/ui-primitives:col-span-2">
        {copy.textarea} · {copy.disabled}
        <Textarea disabled value={copy.notes} />
      </label>
    </div>
  );
}

function Overlays({ copy }: { copy: Copy }) {
  const dialogTrigger = useRef<HTMLButtonElement>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [inspected, setInspected] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [order, setOrder] = useState("newest");
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button ref={dialogTrigger} onClick={() => setDialogOpen(true)}>
          {copy.dialog}
        </Button>
        <Tooltip trigger={<Button>{copy.tooltip}</Button>}>{copy.tooltipText}</Tooltip>
        <Popover>
          <PopoverTrigger render={<Button />}>{copy.popover}</PopoverTrigger>
          <PopoverContent align="start">
            <PopoverTitle className="font-semibold">{copy.popoverTitle}</PopoverTitle>
            <PopoverDescription className="mt-1 text-muted-foreground">
              {copy.popoverDescription}
            </PopoverDescription>
            <PopoverClose render={<Button size="sm" className="mt-3" />}>{copy.close}</PopoverClose>
          </PopoverContent>
        </Popover>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button />}>{copy.menu}</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuGroup>
              <DropdownMenuLabel>{copy.menuActions}</DropdownMenuLabel>
              <DropdownMenuItem onClick={() => setInspected(true)}>{copy.inspect}</DropdownMenuItem>
              <DropdownMenuItem disabled>{copy.archive}</DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator className="my-1" />
            <DropdownMenuCheckboxItem checked={pinned} onCheckedChange={setPinned}>
              {copy.pin}
            </DropdownMenuCheckboxItem>
            <DropdownMenuRadioGroup value={order} onValueChange={setOrder}>
              <DropdownMenuRadioItem value="newest">{copy.newest}</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="oldest">{copy.oldest}</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {inspected && (
        <p role="status" className="text-sm text-muted-foreground">
          {copy.popoverDescription}
        </p>
      )}
      <Dialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title={copy.dialogTitle}
        description={copy.dialogDescription}
        returnFocus={dialogTrigger}
      >
        <Button className="mt-4" onClick={() => setDialogOpen(false)}>
          {copy.close}
        </Button>
      </Dialog>
    </>
  );
}

export const Primitives = () => {
  const { i18n } = useLingui();
  const copy = messages[i18n.locale === "zh" ? "zh" : "en"];
  return (
    <div className="@container/ui-primitives grid gap-6">
      <h1 className="text-xl font-semibold tracking-tight">{copy.heading}</h1>
      <section className="grid gap-3">
        <h2 className="font-semibold">{copy.appearance}</h2>
        {buttonVariants.map((variant) => (
          <div key={variant} className="flex flex-wrap items-center gap-2">
            {sizes.map((size) => (
              <Button key={size} variant={variant} size={size}>
                {copy[variant]} · {size}
              </Button>
            ))}
            <Button variant={variant} disabled>
              {copy[variant]} · {copy.disabled}
            </Button>
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-2">
          {badgeTones.map((tone) => (
            <Badge key={tone} tone={tone}>
              {copy[tone]}
            </Badge>
          ))}
        </div>
      </section>
      <Separator />
      <section className="grid gap-3">
        <h2 className="font-semibold">{copy.fields}</h2>
        <Fields copy={copy} />
      </section>
      <Separator />
      <section className="grid gap-3">
        <h2 className="font-semibold">{copy.layers}</h2>
        <Overlays copy={copy} />
      </section>
      <Separator />
      <section className="grid gap-3">
        <h2 className="font-semibold">{copy.layout}</h2>
        <Tabs.Root defaultValue="overview">
          <Tabs.List aria-label={copy.layout}>
            <Tabs.Tab value="overview">{copy.overview}</Tabs.Tab>
            <Tabs.Tab value="activity">{copy.activity}</Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel value="overview" className="py-3">
            <div className="flex items-center gap-3 text-sm text-muted-foreground">
              <span>{copy.queue}</span>
              <Separator orientation="vertical" />
              <span>{copy.history}</span>
            </div>
          </Tabs.Panel>
          <Tabs.Panel value="activity" className="py-3">
            <ScrollArea
              label={copy.events}
              className="h-28 rounded-control border border-line bg-panel p-2"
            >
              <ol className="divide-y divide-line px-2 text-sm">
                {Array.from({ length: 8 }, (_, index) => index + 1).map((run) => (
                  <li key={run} className="py-2">
                    {copy.event} · {run}
                  </li>
                ))}
              </ol>
            </ScrollArea>
          </Tabs.Panel>
        </Tabs.Root>
      </section>
    </div>
  );
};
