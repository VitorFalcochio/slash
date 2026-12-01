"use client";

import type { BlockNoteEditor, DefaultBlockSchema, DefaultInlineContentSchema } from "@blocknote/core";
import {
  createReactStyleSpec,
  useBlockNoteEditor,
  useComponentsContext,
  useEditorState,
  usePortalElement,
} from "@blocknote/react";
import { Type } from "lucide-react";
import type { FontStyle } from "@/store/settings";

/** Fontes que dá para aplicar num trecho do texto (as mesmas da página). */
export const INLINE_FONTS: { value: FontStyle; label: string }[] = [
  { value: "sans", label: "Padrão" },
  { value: "serif", label: "Serifa" },
  { value: "mono", label: "Mono" },
  { value: "hand", label: "À mão" },
];

/**
 * Estilo "fonte" de um trecho do texto, como negrito ou cor. Fica salvo no conteúdo da página
 * ({ styles: { font: "hand" } }) e é desenhado por CSS (globals.css, [data-inline-font]).
 */
export const FontStyleSpec = createReactStyleSpec(
  { type: "font", propSchema: "string" },
  {
    render: ({ value, contentRef }) => <span data-inline-font={value} ref={contentRef} />,
  },
);

type FontEditor = BlockNoteEditor<
  DefaultBlockSchema,
  DefaultInlineContentSchema,
  { font: { type: "font"; propSchema: "string" } }
>;

/** Botão "Fonte" da barra que aparece ao selecionar texto. */
export function FontStyleButton() {
  const Components = useComponentsContext()!;
  const portalElement = usePortalElement();
  const editor = useBlockNoteEditor() as unknown as FontEditor;

  const current = useEditorState({
    editor,
    selector: ({ editor }) => {
      const fontEditor = editor as unknown as FontEditor;
      // Só aparece se dá para editar e há texto na seleção (não em imagens, por exemplo).
      const blocks = fontEditor.getSelection()?.blocks ?? [fontEditor.getTextCursorPosition().block];
      if (!fontEditor.isEditable || !blocks.some((block) => block.content !== undefined)) return undefined;
      return (fontEditor.getActiveStyles().font as string | undefined) ?? null;
    },
  });

  if (current === undefined) return null;

  const choose = (font: FontStyle | null) => {
    if (font) editor.addStyles({ font });
    else editor.removeStyles({ font: "" });
    editor.focus();
  };

  return (
    <Components.Generic.Menu.Root portalElement={portalElement}>
      <Components.Generic.Menu.Trigger>
        <Components.FormattingToolbar.Button
          className="bn-button"
          label="Fonte"
          mainTooltip="Fonte do trecho selecionado"
          icon={<Type size={18} />}
        />
      </Components.Generic.Menu.Trigger>
      <Components.Generic.Menu.Dropdown className="bn-menu-dropdown">
        <Components.Generic.Menu.Item checked={current === null} onClick={() => choose(null)}>
          Fonte da página
        </Components.Generic.Menu.Item>
        <Components.Generic.Menu.Divider />
        {INLINE_FONTS.map((font) => (
          <Components.Generic.Menu.Item key={font.value} checked={current === font.value} onClick={() => choose(font.value)}>
            <span data-inline-font={font.value}>{font.label}</span>
          </Components.Generic.Menu.Item>
        ))}
      </Components.Generic.Menu.Dropdown>
    </Components.Generic.Menu.Root>
  );
}
