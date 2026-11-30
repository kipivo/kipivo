import "@vitejs/plugin-react/preamble";
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  Input,
  Notice,
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
  ScrollArea,
  Select,
  Separator,
  Tabs,
  Textarea,
  ToastProvider,
  Tooltip,
  TooltipProvider,
  useToast,
} from "@kipivo/ui";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import "./ui-primitives.css";

const items = [
  { label: "Alpha", value: "alpha" },
  { label: "Beta", value: "beta" },
];

function MenuFixture() {
  const [checked, setChecked] = useState(false);
  const [mode, setMode] = useState("alpha");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button>Options</Button>} />
      <DropdownMenuContent className={(state) => (state.open ? "rounded-none" : "")}>
        <DropdownMenuItem>Inspect</DropdownMenuItem>
        <DropdownMenuCheckboxItem checked={checked} onCheckedChange={setChecked}>
          Include archived
        </DropdownMenuCheckboxItem>
        <DropdownMenuRadioGroup value={mode} onValueChange={setMode}>
          <DropdownMenuRadioItem value="alpha">Mode A</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="beta">Mode B</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PopoverFixture() {
  return (
    <div className="fixed right-3 bottom-3">
      <Popover>
        <PopoverTrigger render={<Button>Details</Button>} />
        <PopoverContent side="bottom" align="end">
          <PopoverTitle>Fixture details</PopoverTitle>
          <PopoverClose render={<Button size="sm">Close details</Button>} />
        </PopoverContent>
      </Popover>
    </div>
  );
}

function ToastFixture() {
  const toast = useToast();
  return (
    <div className="flex flex-wrap gap-2">
      <Button onClick={() => toast({ title: "Saved" })}>Notify success</Button>
      <Button onClick={() => toast({ title: "Try again", kind: "error" })}>Notify error</Button>
      <Button
        onClick={() => {
          for (const title of ["First", "Second", "Third", "Fourth"]) {
            toast({ title, kind: "error" });
          }
        }}
      >
        Send four notices
      </Button>
    </div>
  );
}

function Fixture() {
  const [choice, setChoice] = useState<string | null>(null);
  return (
    <main aria-label="Primitives fixture" className="mx-auto grid max-w-2xl gap-4 p-4">
      <h1 className="text-lg font-semibold">Shared primitives</h1>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" className="rounded-none bg-positive-soft">
          Override radius
        </Button>
        <MenuFixture />
        <Badge tone="positive">Ready</Badge>
        <Tooltip trigger={<Button>Help</Button>}>Keyboard help</Tooltip>
      </div>
      <label className="grid gap-1">
        Name
        <Input />
      </label>
      <label className="grid gap-1">
        Notes
        <Textarea rows={3} />
      </label>
      <Select
        id="fixture-select"
        label="Choice"
        items={items}
        value={choice}
        onValueChange={setChoice}
        placeholder="Choose an option"
      />
      <Separator />
      <Tabs.Root defaultValue="first">
        <Tabs.List aria-label="Modes">
          <Tabs.Tab value="first">First tab</Tabs.Tab>
          <Tabs.Tab value="second">Second tab</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="first">First tab content</Tabs.Panel>
        <Tabs.Panel value="second">Second tab content</Tabs.Panel>
      </Tabs.Root>
      <ScrollArea label="Evidence" className="h-16">
        <pre className="w-220">Wide evidence</pre>
      </ScrollArea>
      <Notice>Report ready</Notice>
      <ToastFixture />
      <PopoverFixture />
    </main>
  );
}

createRoot(document.getElementById("fixture")!).render(
  <TooltipProvider delay={0}>
    <ToastProvider label="Notifications" closeLabel="Dismiss">
      <Fixture />
    </ToastProvider>
  </TooltipProvider>,
);
