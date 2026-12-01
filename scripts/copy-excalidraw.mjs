// Copia as fontes do Excalidraw (usado nas páginas-canvas) para public/excalidraw,
// para o canvas funcionar sem internet. A fonte chinesa (Xiaolai, ~13 MB) fica de fora.
import { cpSync, existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "node_modules", "@excalidraw", "excalidraw", "dist", "prod", "fonts");
const target = join(root, "public", "excalidraw", "fonts");

if (!existsSync(target) || readdirSync(target).length === 0) {
  cpSync(source, target, { recursive: true, filter: (src) => !src.includes("Xiaolai") });
  console.log("Fontes do Excalidraw copiadas para public/excalidraw/fonts");
}
