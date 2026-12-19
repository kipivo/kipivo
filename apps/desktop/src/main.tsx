import { ThemeProvider } from "@kipivo/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Chat } from "./features/chat/chat.tsx";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider attribute="data-theme" storageKey="kipivo.theme" defaultTheme="system">
      <Chat />
    </ThemeProvider>
  </StrictMode>,
);
