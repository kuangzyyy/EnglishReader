import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { PrintPreview } from "./features/vocabulary/PrintPreview";
import "./styles/index.css";
import "./styles/vocabulary.css";

const root = document.getElementById("root");
if (root === null) throw new Error("找不到应用挂载节点");

const printWindow = window.location.hash === "#vocabulary-print";
document.documentElement.dataset.theme =
  localStorage.getItem("englishreader-theme") ?? "light";

createRoot(root).render(
  <StrictMode>{printWindow ? <PrintPreview /> : <App />}</StrictMode>,
);
