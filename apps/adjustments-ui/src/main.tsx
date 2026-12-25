import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AllCommunityModule, ModuleRegistry } from "ag-grid-community";
import App from "./App";
import { StageshowStandalonePage } from "./components/CurveStudioStageshow";
import "./index.css";

ModuleRegistry.registerModules([AllCommunityModule]);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

const params = new URLSearchParams(window.location.search);
const isStageshow = params.get("demo") === "stageshow";
const isCapture = params.get("capture") === "1";
const initialTheme = params.get("theme") === "dark" ? "dark" : "light";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isStageshow ? (
      <StageshowStandalonePage capture={isCapture} initialTheme={initialTheme} />
    ) : (
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    )}
  </StrictMode>,
);
