"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Trash2, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { roleLabel } from "@/components/projects/project-badges";
import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";
import { dateTime } from "@/lib/format";
import { MEMBER_ROLES, type MemberRole, type ProjectMember } from "@/lib/types";
import {
  addProjectMemberAction,
  removeProjectMemberAction,
  updateProjectMemberAction,
} from "../actions";

const ROLE_HINT: Record<MemberRole, { es: string; en: string }> = {
  OWNER: {
    es: "Todo, incluido borrar el proyecto.",
    en: "Everything, including deleting the project.",
  },
  ADMIN: {
    es: "Todo menos borrar el proyecto.",
    en: "Everything except deleting the project.",
  },
  DEVELOPER: {
    es: "Conexiones, links de conexión y eventos. Sin miembros ni ajustes.",
    en: "Connections, setup links and events. No members or settings.",
  },
  VIEWER: { es: "Solo lectura.", en: "Read only." },
};

export function MembersManager({
  projectId,
  members,
  currentEmail,
}: {
  projectId: string;
  members: ProjectMember[];
  currentEmail: string | null;
}) {
  const locale = useLocale();
  const router = useRouter();
  const [, startTransition] = useTransition();

  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<MemberRole>("DEVELOPER");
  const [busy, setBusy] = useState(false);
  const [rowBusy, setRowBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ProjectMember | null>(null);

  const refresh = () => startTransition(() => router.refresh());

  async function add() {
    const value = email.trim().toLowerCase();
    if (!value || !value.includes("@")) {
      toast.error(t(locale, "Poné un email válido", "Enter a valid email"));
      return;
    }
    setBusy(true);
    const res = await addProjectMemberAction(projectId, {
      email: value,
      role,
      ...(name.trim() ? { name: name.trim() } : {}),
    });
    setBusy(false);
    if (res.ok) {
      toast.success(t(locale, "Miembro agregado", "Member added"));
      setOpen(false);
      setEmail("");
      setName("");
      refresh();
    } else {
      toast.error(res.error ?? t(locale, "No se pudo agregar", "Couldn't add them"));
    }
  }

  async function changeRole(m: ProjectMember, next: MemberRole) {
    setRowBusy(m.id);
    const res = await updateProjectMemberAction(projectId, m.id, { role: next });
    setRowBusy(null);
    if (res.ok) {
      toast.success(t(locale, "Rol actualizado", "Role updated"));
      refresh();
    } else {
      toast.error(res.error ?? t(locale, "No se pudo cambiar el rol", "Couldn't change the role"));
    }
  }

  async function remove(m: ProjectMember) {
    setRowBusy(m.id);
    const res = await removeProjectMemberAction(projectId, m.id);
    setRowBusy(null);
    setConfirm(null);
    if (res.ok) {
      toast.success(t(locale, "Miembro quitado", "Member removed"));
      refresh();
    } else {
      toast.error(res.error ?? t(locale, "No se pudo quitar", "Couldn't remove them"));
    }
  }

  const owners = members.filter((m) => m.role === "OWNER").length;

  return (
    <>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-muted-foreground">
          {t(
            locale,
            "Quién entra a este proyecto desde la consola. Se identifican por su email de login.",
            "Who can open this project in the console. People are matched by their login email.",
          )}
        </p>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger
            render={
              <Button className="shrink-0">
                <UserPlus className="size-4" /> {t(locale, "Agregar miembro", "Add member")}
              </Button>
            }
          />
          <DialogContent className="sm:max-w-[460px]">
            <DialogHeader>
              <DialogTitle>{t(locale, "Agregar miembro", "Add member")}</DialogTitle>
              <DialogDescription>
                {t(
                  locale,
                  "Va a poder entrar con su cuenta de Melonhelp. Si todavía no tiene, se vincula al primer ingreso.",
                  "They will sign in with their Melonhelp account. If they don't have one yet, it links on first sign-in.",
                )}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label>Email</Label>
                <Input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="persona@empresa.com"
                  autoFocus
                />
              </div>
              <div className="space-y-1.5">
                <Label>{t(locale, "Nombre (opcional)", "Name (optional)")}</Label>
                <Input value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label>{t(locale, "Rol", "Role")}</Label>
                <NativeSelect
                  value={role}
                  onChange={(e) => setRole(e.target.value as MemberRole)}
                >
                  {MEMBER_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {roleLabel(r, locale)}
                    </option>
                  ))}
                </NativeSelect>
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  {ROLE_HINT[role][locale]}
                </p>
              </div>
              <Button onClick={add} disabled={busy} className="w-full">
                {busy && <Loader2 className="size-4 animate-spin" />}
                {t(locale, "Agregar", "Add")}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <Card className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-2.5 font-medium">{t(locale, "Persona", "Person")}</th>
                <th className="px-4 py-2.5 font-medium">{t(locale, "Rol", "Role")}</th>
                <th className="px-4 py-2.5 font-medium">{t(locale, "Alta", "Added")}</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {members.map((m) => {
                const isLastOwner = m.role === "OWNER" && owners <= 1;
                return (
                  <tr key={m.id} className="transition-colors hover:bg-muted/50">
                    <td className="max-w-[280px] px-4 py-3">
                      <span className="block truncate font-medium text-fg-2">
                        {m.name || m.email}
                        {m.email === currentEmail && (
                          <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                            ({t(locale, "vos", "you")})
                          </span>
                        )}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {m.email}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <NativeSelect
                        value={m.role}
                        disabled={rowBusy === m.id || isLastOwner}
                        onChange={(e) => changeRole(m, e.target.value as MemberRole)}
                        className="w-[150px]"
                      >
                        {MEMBER_ROLES.map((r) => (
                          <option key={r} value={r}>
                            {roleLabel(r, locale)}
                          </option>
                        ))}
                      </NativeSelect>
                    </td>
                    <td
                      className="whitespace-nowrap px-4 py-3 text-xs text-muted-foreground"
                      suppressHydrationWarning
                    >
                      {dateTime(m.createdAt)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={rowBusy === m.id || isLastOwner}
                        title={
                          isLastOwner
                            ? t(
                                locale,
                                "Tiene que quedar al menos un dueño",
                                "There must be at least one owner",
                              )
                            : undefined
                        }
                        onClick={() => setConfirm(m)}
                      >
                        {rowBusy === m.id ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="size-3.5" />
                        )}
                        {t(locale, "Quitar", "Remove")}
                      </Button>
                    </td>
                  </tr>
                );
              })}
              {members.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-sm text-muted-foreground">
                    {t(
                      locale,
                      "Todavía no hay miembros: solo el superadmin de plataforma ve este proyecto.",
                      "No members yet: only the platform superadmin can see this project.",
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <Dialog open={confirm !== null} onOpenChange={(o: boolean) => !o && setConfirm(null)}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>{t(locale, "Quitar miembro", "Remove member")}</DialogTitle>
            <DialogDescription>
              {t(
                locale,
                `${confirm?.email ?? ""} pierde el acceso a este proyecto. Se puede volver a agregar cuando quieras.`,
                `${confirm?.email ?? ""} loses access to this project. You can add them back any time.`,
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirm(null)}>
              {t(locale, "Cancelar", "Cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => confirm && remove(confirm)}
              disabled={rowBusy !== null}
            >
              {rowBusy !== null && <Loader2 className="size-4 animate-spin" />}
              {t(locale, "Quitar", "Remove")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
