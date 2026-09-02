"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { sendTestMessageAction } from "../actions";
import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";

/** Formulario "Enviar mensaje de prueba" del detalle de conexión. */
export function SendTestForm({
  connectionId,
  defaultTo = "",
}: {
  connectionId: string;
  defaultTo?: string;
}) {
  const locale = useLocale();
  const router = useRouter();
  const [to, setTo] = useState(defaultTo);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [, startTransition] = useTransition();

  async function submit() {
    if (!to.trim() || !text.trim()) {
      toast.error(t(locale, "Completá destinatario y texto", "Fill in recipient and text"));
      return;
    }
    setBusy(true);
    const res = await sendTestMessageAction({ connectionId, to: to.trim(), text: text.trim() });
    setBusy(false);
    if (res.ok) {
      toast.success(t(locale, "Mensaje enviado", "Message sent"));
      setText("");
      startTransition(() => router.refresh());
    } else {
      toast.error(res.error ?? t(locale, "No se pudo enviar", "Couldn't send"));
    }
  }

  return (
    <div className="space-y-2.5">
      <div className="space-y-1.5">
        <Label>{t(locale, "Destinatario", "Recipient")}</Label>
        <Input
          value={to}
          onChange={(e) => setTo(e.target.value)}
          placeholder={t(locale, "peerId / número / email", "peerId / number / email")}
        />
      </div>
      <div className="space-y-1.5">
        <Label>{t(locale, "Mensaje", "Message")}</Label>
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
          placeholder={t(locale, "Hola, prueba desde la consola…", "Hi, test from the console…")}
        />
      </div>
      <Button onClick={submit} disabled={busy} className="w-full">
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
        {t(locale, "Enviar mensaje de prueba", "Send test message")}
      </Button>
    </div>
  );
}
