import "@xyflow/react/dist/style.css";
import { createRoot } from "react-dom/client";
import { App, applyTheme, savedTheme } from "./App.tsx";
import { takeToken } from "./api.ts";
import "./styles.css";

takeToken();
applyTheme(savedTheme());
createRoot(document.getElementById("root")!).render(<App />);
