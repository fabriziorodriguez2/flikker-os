import type { Metadata } from "next";
import { getFlikkerAccountToken } from "@/lib/flikker-account-cookie";
import { isStoreSubdomain } from "@/src/storefront/host";
import { isB64Url43 } from "@/src/storefront/mi-flikker-connect";
import ConnectClient, { type ConnectView } from "./connect-client";

const API_URL = process.env.API_URL ?? "http://localhost:3000";

export const metadata: Metadata = {
  title: "Conectar con una tienda · Mi Flikker",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};
export const dynamic = "force-dynamic";

type Search = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : "");

/**
 * C5.3 — `/mi-flikker/conectar` (host central). Una tienda pide reconocer a
 * la persona. La tienda se resuelve por subdominio en la API (publicada y
 * habilitada); la vuelta la deriva la API, nunca este enlace. Sin sesión, se
 * usa el ingreso existente de Mi Flikker y se vuelve acá.
 */
export default async function ConnectPage({ searchParams }: { searchParams: Promise<Search> }) {
  const q = await searchParams;
  const request = {
    tienda: one(q.tienda),
    state: one(q.state),
    challenge: one(q.code_challenge),
  };
  const valid = isStoreSubdomain(request.tienda) && isB64Url43(request.state) && isB64Url43(request.challenge) && one(q.code_challenge_method) === "S256";
  if (!valid) return <ConnectClient kind="invalid" request={request} />;

  const aviso = one(q.aviso);
  const notice = aviso === "error" || aviso === "limite" ? aviso : null;
  const session = await getFlikkerAccountToken();
  if (!session) return <ConnectClient kind="login" request={request} />;

  const res = await fetch(`${API_URL}/public/flikker-account/connect/${request.tienda}`, {
    headers: { "x-flikker-account-session": session },
    cache: "no-store",
  }).catch(() => null);
  if (res?.status === 401) return <ConnectClient kind="login" request={request} />;
  if (!res?.ok) return <ConnectClient kind={res?.status === 404 ? "unavailable" : "error"} request={request} />;
  const view = (await res.json()) as ConnectView & { redirectUri?: string };
  // La vuelta derivada no se manda al navegador: solo lo que hace falta mostrar.
  const { store, account, alreadyConnected } = view;
  return <ConnectClient kind="consent" request={request} view={{ store, account, alreadyConnected }} notice={notice} />;
}
