"use client";

import { useEffect, useState } from "react";
import { useDocuments } from "@/store/documents";
import { flushPageContent, loadPageContent } from "./page-content";

type PageContent = { status: "loading" } | { status: "ready"; content?: string } | { status: "error" };

/**
 * Carrega o conteúdo da página quando ela é aberta; ao sair, grava o que estava esperando a pausa.
 * Mudar `revision` lê o arquivo de novo (conteúdo alterado por fora, ex.: Slash Connect).
 */
export function usePageContent(id: string, revision = 0): PageContent {
  // Guarda de qual página/revisão é o estado: trocar uma das duas volta a "carregando" sem setState no efeito.
  const key = `${id}:${revision}`;
  const [state, setState] = useState<PageContent & { key?: string }>({ status: "loading" });

  useEffect(() => {
    let alive = true;
    loadPageContent(id)
      .then((content) => {
        // Se a migração não rodou, o conteúdo antigo ainda está no store.
        const legacy = useDocuments.getState().docs[id]?.content;
        if (alive) setState({ key, status: "ready", content: content ?? legacy ?? undefined });
      })
      .catch((error) => {
        console.error("Falha ao abrir a página", error);
        if (alive) setState({ key, status: "error" });
      });
    return () => {
      alive = false;
      flushPageContent(id);
    };
  }, [id, key]);

  return state.key === key ? state : { status: "loading" };
}
