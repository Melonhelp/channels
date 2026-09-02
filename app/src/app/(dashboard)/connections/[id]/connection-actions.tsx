"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Power, PlugZap, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { connectionOpAction, removeConnectionAction } from "../actions";
import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";
import type { Connection } from "@/lib/types";

/** Acciones de ciclo de vida en el header del detalle de conexión. */
export function ConnectionActions({ connection }: { connection: Connection }) {
  const locale = useLocale();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [, startTransition] = useTransition();

  const expected = connection.displayName || connection.externalId;

  async function run(op: "activate" | "disconnect" | "resubscribe", label: string) {
    setBusy(op);
    const res = await connectionOpAction(connection.id, op);
    setBusy(null);
    if (res.ok) {
      toast.success(label);
      startTransition(() => router.refresh());
    } else {
      toast.error(res.error ?? t(locale, "No se pudo completar", "Couldn't complete"));
    }
  }

  async function remove() {
    setBusy("remove");
    const res = await removeConnectionAction(connection.id);
    setBusy(null);
    if (res.ok) {
      toast.success(t(locale, "Conexión eliminada", "Connection removed"));
      router.push("/connections");
    } else {
      toast.error(res.error ?? t(locale, "No se pudo eliminar", "Couldn't remove"));
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        size="lg"
        disabled={busy !== null}
        onClick={() => run("activate", t(locale, "Conexión activada", "Connection activated"))}
      >
        {busy === "activate" ? (
          <Loader2 className="size-4 animate-spin" />
        ) : (
          <Power className="size-4" />
        )}
        {t(locale, "Activar", "Activate")}
      </Button>
      <Button
        variant="outline"
        size="lg"
        disabled={busy !== null}
        onClick={() => run("resubscribe", t(locale, "Re-suscripción enviada", "Resubscribe sent"))}
      >
        {busy === "resubscribe" ? (
          <Loader2 className="size-4 animate-spin" />
        ) : (
          <RefreshCw className="size-4" />
        )}
        {t(locale, "Re-suscribir", "Resubscribe")}
      </Button>
      <Button
        variant="outline"
        size="lg"
        disabled={busy !== null}
        onClick={() => run("disconnect", t(locale, "Conexión desconectada", "Connection disconnected"))}
      >
        {busy === "disconnect" ? (
          <Loader2 className="size-4 animate-spin" />
        ) : (
          <PlugZap className="size-4" />
        )}
        {t(locale, "Desconectar", "Disconnect")}
      </Button>
      <Button
        variant="destructive"
        size="lg"
        disabled={busy !== null}
        onClick={() => {
          setConfirmText("");
          setConfirmOpen(true);
        }}
      >
        <Trash2 className="size-4" />
        {t(locale, "Eliminar", "Remove")}
      </Button>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="sm:max-w-[460px]">
          <DialogHeader>
            <DialogTitle>{t(locale, "Eliminar conexión", "Remove connection")}</DialogTitle>
            <DialogDescription>
              {t(
                locale,
                "Se borran la conexión, sus rutas y su historial de mensajes. No se puede deshacer.",
                "The connection, its routes and message history are deleted. This can't be undone.",
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label>
              {t(locale, "Escribí", "Type")} <code className="font-mono text-fg-2">{expected}</code>{" "}
              {t(locale, "para confirmar", "to confirm")}
            </Label>
            <Input
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              autoFocus
            />
          </div>
          <Button
            variant="destructive"
            disabled={confirmText !== expected || busy !== null}
            onClick={remove}
          >
            {busy === "remove" && <Loader2 className="size-4 animate-spin" />}
            {t(locale, "Eliminar definitivamente", "Delete permanently")}
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
