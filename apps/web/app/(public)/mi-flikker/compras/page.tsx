import { redirect } from "next/navigation";

/** La lista vive en la pestaña; esta ruta no puede caer en `[businessId]`. */
export default function ComprasPage() {
  redirect("/mi-flikker?tab=compras");
}
