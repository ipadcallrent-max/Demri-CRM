import { createServerClient, DEFAULT_COOKIE_OPTIONS } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// « /f/ » : lien public d'une facture, protégé par son jeton signé.
const PUBLIC = ["/login", "/auth", "/f/"];

export async function middleware(request: NextRequest) {
  // Connecteur Claude : authentifié par son propre jeton, sans cookie de session.
  if (/^\/(api\/)?mcp(\/|$)/.test(request.nextUrl.pathname)) return NextResponse.next();
  let response = NextResponse.next({ request });
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll(list) {
          list.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          list.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        },
      },
    },
  );
  const {
    data: { user },
  } = await supabase.auth.getUser();
  // Safari efface au bout de 7 jours les cookies posés par du JavaScript. À chaque ouverture de page,
  // le serveur repose ceux de la session : on reste connecté dans l'application installée.
  if (user && !response.cookies.getAll().length && request.headers.get("sec-fetch-dest") === "document") {
    for (const { name, value } of request.cookies.getAll())
      if (name.startsWith("sb-")) response.cookies.set(name, value, { ...DEFAULT_COOKIE_OPTIONS, secure: request.nextUrl.protocol === "https:" });
  }
  const path = request.nextUrl.pathname;
  if (!user && !PUBLIC.some((p) => path.startsWith(p))) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return response;
}

// Le manifeste, le service worker et la page hors connexion sont lus sans session : ils ne contiennent aucune donnée.
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|sw.js|hors-connexion.html|manifest.webmanifest|.*\\.(?:svg|png|jpg|ico)$).*)"],
};
