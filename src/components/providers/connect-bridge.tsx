"use client";

import { useEffect } from "react";
import { toast } from "sonner";
import { applyConnectCommand, CommandError } from "@/lib/connect-commands";

// Recebe os comandos de escrita do Slash Connect (processo principal → janela), aplica pelos stores
// do app e devolve o resultado. Cada escrita mostra um aviso, para o usuário saber o que mudou.
export function ConnectBridge() {
  useEffect(() => {
    const connect = window.slash?.connect;
    if (!connect?.onCommand) return;

    // Um comando por vez, na ordem em que chegaram (ex.: criar a página e depois escrever nela).
    let queue = Promise.resolve();
    return connect.onCommand((id, command) => {
      queue = queue.then(async () => {
        try {
          const { notice, result } = await applyConnectCommand(command);
          connect.respond(id, { ok: true, result });
          toast(`Slash Connect ${notice}`);
        } catch (error) {
          console.error("[Slash Connect] falha ao aplicar comando", error);
          const known = error instanceof CommandError;
          connect.respond(id, {
            ok: false,
            error: {
              code: known ? error.code : "write_failed",
              message: known ? error.message : "Não foi possível gravar a alteração",
              status: known ? error.status : 500,
            },
          });
        }
      });
    });
  }, []);

  return null;
}
