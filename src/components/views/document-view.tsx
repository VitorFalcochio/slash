"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { Cover } from "@/components/document/cover";
import { DocTags } from "@/components/document/doc-tags";
import { ArchivedBanner, Navbar } from "@/components/document/navbar";
import { Toolbar } from "@/components/document/toolbar";
import { LockScreen } from "@/components/lock/lock-screen";
import { useLock } from "@/lib/lock";
import { canvasContentId, savePageContent } from "@/lib/page-content";
import { usePageContent } from "@/lib/use-page-content";
import { useEffect } from "react";
import { useDocuments, type Doc } from "@/store/documents";
import { useSettings } from "@/store/settings";
import { useUi } from "@/store/ui";

const Editor = dynamic(() => import("@/components/editor/editor"), { ssr: false });
const Canvas = dynamic(() => import("@/components/canvas/canvas"), { ssr: false });

export function DocumentView({ id }: { id: string }) {
  const doc = useDocuments((s) => s.docs[id]);
  const update = useDocuments((s) => s.update);
  const hydrated = useDocuments((s) => s.hydrated);
  const unlocked = useLock((s) => s.unlocked);
  const exists = Boolean(doc && !doc.isArchived);

  useEffect(() => {
    if (exists) useSettings.getState().set({ lastPageId: id });
  }, [exists, id]);

  if (!hydrated) return null;

  if (!doc) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
        <div className="titlebar fixed inset-x-0 top-0 h-11" />
        <h2 className="text-lg font-semibold">Página não encontrada</h2>
        <Link href="/documents" className="text-sm text-accent hover:underline">
          Voltar para o início
        </Link>
      </div>
    );
  }

  // Página protegida e bloqueada: só o título aparece (sem capa, etiquetas nem conteúdo).
  if (doc.isLocked && !unlocked) {
    return (
      <div data-doc={doc.id} data-font={doc.font} className="pb-40">
        <Navbar doc={doc} />
        {doc.isArchived && <ArchivedBanner doc={doc} />}
        <div className="doc-width mx-auto pt-12">
          <Toolbar doc={doc} preview />
          <LockScreen />
        </div>
      </div>
    );
  }

  // Canvas: o quadro ocupa a tela toda abaixo da barra do topo (o título é editado na própria barra).
  if (doc.kind === "canvas") {
    return (
      <div data-doc={doc.id} className="flex h-full flex-col">
        <Navbar doc={doc} />
        {doc.isArchived && <ArchivedBanner doc={doc} />}
        <CanvasBody doc={doc} />
      </div>
    );
  }

  return (
    <div data-doc={doc.id} data-font={doc.font} className="pb-40">
      <Navbar doc={doc} />
      {doc.isArchived && <ArchivedBanner doc={doc} />}
      <Cover cover={doc.coverImage} onChange={(coverImage) => update(doc.id, { coverImage })} />
      <div className="doc-width mx-auto">
        <Toolbar doc={doc} />
        <DocTags doc={doc} />
        <PageBody doc={doc} />
      </div>
    </div>
  );
}

function CanvasBody({ doc }: { doc: Doc }) {
  const update = useDocuments((s) => s.update);
  const contentId = canvasContentId(doc.id);
  const page = usePageContent(contentId);

  return (
    <div className="slash-canvas min-h-0 flex-1 overflow-hidden border-t border-border">
      {page.status === "ready" && (
        <Canvas
          key={doc.id}
          initialContent={page.content}
          onChange={(serialize) => savePageContent(contentId, serialize, () => update(doc.id, {}))}
        />
      )}
      {page.status === "error" && (
        <p className="p-4 text-sm text-red-500">
          Não foi possível abrir o desenho desta página. Para não perder nada, ele não será editado agora.
        </p>
      )}
    </div>
  );
}

/**
 * O conteúdo fica num componente próprio para ser lido do disco de novo a cada desbloqueio
 * (o que foi digitado antes de bloquear já foi gravado, ver lib/lock.ts).
 */
function PageBody({ doc }: { doc: Doc }) {
  const update = useDocuments((s) => s.update);
  // Conteúdo alterado pelo Slash Connect: lê de novo e recria o editor com o texto novo.
  const revision = useUi((s) => s.contentRevisions[doc.id] ?? 0);
  const page = usePageContent(doc.id, revision);

  return (
    <>
      {page.status === "ready" && (
        <Editor
          key={`${doc.id}:${revision}`}
          initialContent={page.content}
          onConvertToCanvas={() => update(doc.id, { kind: "canvas" })}
          onChange={(serialize) =>
            // Depois da pausa, grava o arquivo da página e atualiza a data de edição
            // (e descarta o conteúdo antigo do arquivo principal, se ainda estiver lá).
            savePageContent(doc.id, serialize, () =>
              update(doc.id, doc.content === undefined ? {} : { content: undefined }),
            )
          }
        />
      )}
      {page.status === "error" && (
        <p className="px-[54px] text-sm text-red-500">
          Não foi possível abrir o conteúdo desta página. Para não perder nada, ela não será editada agora.
        </p>
      )}
    </>
  );
}
