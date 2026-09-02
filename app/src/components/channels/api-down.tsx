import { TriangleAlert } from "lucide-react";
import { Card } from "@/components/ui/card";
import { t, type Locale } from "@/lib/i18n";

/**
 * Aviso de que la api de channels no respondió. Todas las pantallas renderizan
 * igual con estado vacío; esto explica por qué no hay datos.
 */
export function ApiDownCard({ locale }: { locale: Locale }) {
  return (
    <Card className="flex flex-row items-start gap-3 border border-warning/30 bg-warning/5 p-4 text-sm">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
      <div>
        <p className="font-medium text-fg-2">
          {t(locale, "No se pudo contactar la API de Channels", "Couldn't reach the Channels API")}
        </p>
        <p className="mt-0.5 text-muted-foreground">
          {t(
            locale,
            "Revisá que channels/api esté corriendo y que API_INTERNAL_URL apunte al puerto correcto (por defecto http://localhost:4200).",
            "Check that channels/api is running and that API_INTERNAL_URL points to the right port (default http://localhost:4200).",
          )}
        </p>
      </div>
    </Card>
  );
}
