"use client";

import "@excalidraw/excalidraw/index.css";
import { Excalidraw, getSceneVersion, serializeAsJSON } from "@excalidraw/excalidraw";
import type { ExcalidrawInitialDataState } from "@excalidraw/excalidraw/types";
import { useTheme } from "next-themes";
import { useEffect, useMemo, useRef } from "react";

// As fontes do Excalidraw ficam em public/excalidraw (ver scripts/copy-excalidraw.mjs),
// para o canvas funcionar sem internet.
if (typeof window !== "undefined") {
  (window as unknown as { EXCALIDRAW_ASSET_PATH: string }).EXCALIDRAW_ASSET_PATH = "/excalidraw/";
}

// A tradução pt-BR do Excalidraw ainda deixa alguns itens do menu em inglês.
const MISSING_TRANSLATIONS: Record<string, string> = {
  "Toggle grid": "Mostrar grade",
  "Snap to objects": "Alinhar aos objetos",
  "Canvas & Shape properties": "Propriedades do quadro e das formas",
};

/** Distância entre os pontos do fundo, em zoom 100%. */
const DOT_GAP = 24;

type CanvasProps = {
  initialContent?: string;
  /** Recebe uma função que gera o JSON do desenho; quem chama decide quando rodar. */
  onChange?: (serialize: () => string) => void;
};

export default function Canvas({ initialContent, onChange }: CanvasProps) {
  const { resolvedTheme } = useTheme();
  const rootRef = useRef<HTMLDivElement>(null);

  const initialData = useMemo<ExcalidrawInitialDataState>(() => {
    const data = initialContent ? JSON.parse(initialContent) : {};
    // Fundo transparente deixa aparecer o fundo do app (o branco padrão vira #121212 no escuro).
    // Uma cor escolhida pelo usuário é mantida.
    const background = data.appState?.viewBackgroundColor;
    const viewBackgroundColor = !background || background === "#ffffff" ? "transparent" : background;
    return {
      elements: data.elements,
      appState: { ...data.appState, viewBackgroundColor },
      files: data.files,
      scrollToContent: Boolean(initialContent),
    };
  }, [initialContent]);

  // O onChange do Excalidraw roda até ao mover o mouse; só grava quando o desenho muda de verdade.
  const lastVersion = useRef<number | null>(null);

  // O zoom do Excalidraw fica no rodapé; o CSS (globals.css) encaixa ele no fim da barra de
  // ferramentas, que foi para baixo. Para isso precisa das medidas dos dois.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => {
      const toolbar = root.querySelector<HTMLElement>(".App-toolbar");
      const zoom = root.querySelector<HTMLElement>(".zoom-actions");
      if (!toolbar || !zoom) return;
      root.style.setProperty("--slash-toolbar-w", `${toolbar.offsetWidth}px`);
      root.style.setProperty("--slash-toolbar-h", `${toolbar.offsetHeight}px`);
      root.style.setProperty("--slash-zoom-w", `${zoom.offsetWidth}px`);
      root.style.setProperty("--slash-zoom-h", `${zoom.offsetHeight}px`);
    };
    const observer = new ResizeObserver(measure);
    // A interface do Excalidraw monta depois; observa até ela aparecer.
    const mutations = new MutationObserver(() => {
      for (const label of root.querySelectorAll(".context-menu-item__label")) {
        const text = label.textContent ?? "";
        if (MISSING_TRANSLATIONS[text]) label.textContent = MISSING_TRANSLATIONS[text];
      }
      const toolbar = root.querySelector(".App-toolbar");
      const zoom = root.querySelector(".zoom-actions");
      if (toolbar && zoom) {
        observer.observe(toolbar);
        observer.observe(zoom);
        measure();
      }
    });
    mutations.observe(root, { childList: true, subtree: true });
    return () => {
      mutations.disconnect();
      observer.disconnect();
    };
  }, []);

  return (
    <div ref={rootRef} className="slash-canvas-dots h-full w-full">
      <Excalidraw
        initialData={initialData}
        langCode="pt-BR"
        theme={resolvedTheme === "dark" ? "dark" : "light"}
        UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false } }}
        // Os pontos do fundo andam e mudam de tamanho junto com o desenho.
        onScrollChange={(scrollX, scrollY, zoom) => {
          const root = rootRef.current;
          if (!root) return;
          // Longe demais os pontos virariam um chuvisco, perto demais ficariam soltos: o espaçamento
          // dobra ou cai pela metade para ficar sempre entre 16 e 32 px na tela (e continua
          // alinhado com o desenho, porque é sempre o passo base vezes uma potência de 2).
          let gap = DOT_GAP * zoom.value;
          while (gap < DOT_GAP * 0.67) gap *= 2;
          while (gap > DOT_GAP * 1.34) gap /= 2;
          root.style.backgroundSize = `${gap}px ${gap}px`;
          root.style.backgroundPosition = `${scrollX * zoom.value}px ${scrollY * zoom.value}px`;
        }}
        onChange={(elements, appState, files) => {
          const version = getSceneVersion(elements);
          if (lastVersion.current === null) {
            lastVersion.current = version;
            return;
          }
          if (version === lastVersion.current) return;
          lastVersion.current = version;
          onChange?.(() => serializeAsJSON(elements, appState, files, "local"));
        }}
      />
    </div>
  );
}
