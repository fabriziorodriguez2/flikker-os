/**
 * Validación de campos del paso 1 antes de autoguardar. Un campo con
 * formato inválido no se manda (se marca en pantalla): así un email a medio
 * escribir no frena el guardado del resto. El backend vuelve a validar todo.
 */

export const SUBDOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

export function subdomainFormatProblem(name: string): string | null {
  if (name.length < 3 || name.length > 30) return "Tiene que tener entre 3 y 30 caracteres.";
  if (!SUBDOMAIN_PATTERN.test(name) || name.includes("--")) {
    return "Usá solo letras minúsculas, números y guiones (sin tildes ni espacios).";
  }
  return null;
}

export function identityFieldProblem(key: string, value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = typeof value === "string" ? value.trim() : "";
  switch (key) {
    case "publicName":
      return text.length < 2 ? "Escribí al menos 2 letras." : null;
    case "email":
      return text && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(text) ? "Revisá el email." : null;
    case "phone":
      return text && !/^\+?[0-9 ()-]{6,24}$/.test(text)
        ? "Usá solo números, espacios y guiones (mínimo 6)."
        : null;
    case "subdomain":
      return text ? subdomainFormatProblem(text) : null;
    default:
      return null;
  }
}
