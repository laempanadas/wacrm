import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { evaluateRequestShield } from '@/lib/security/request-shield';

function isNonSessionApiPath(pathname: string): boolean {
  return (
    pathname === '/api/whatsapp/webhook' ||
    pathname.startsWith('/api/whatsapp/webhook/') ||
    pathname === '/api/payments/mercado-pago/webhook' ||
    pathname.startsWith('/api/payments/mercado-pago/webhook/') ||
    pathname.startsWith('/api/public/') ||
    pathname.startsWith('/api/v1/') ||
    pathname.startsWith('/api/cron/') ||
    pathname === '/api/automations/cron' ||
    pathname === '/api/flows/cron' ||
    pathname.startsWith('/api/invitations/')
  );
}

export async function proxy(request: NextRequest) {
  const shieldBlock = evaluateRequestShield(request);
  if (shieldBlock) {
    return shieldBlock;
  }

  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  // getUser() transparently refreshes an expired access token, which
  // ROTATES the refresh token and writes the new cookies onto
  // `supabaseResponse` via setAll() above. Any response we return in
  // place of `supabaseResponse` (every redirect / JSON branch below)
  // is a fresh object that does NOT carry those Set-Cookie headers, so
  // the rotated token never reaches the browser. The next request then
  // replays the old, now-consumed refresh token, the refresh fails, and
  // the session wedges — the user gets a broken reload after idling and
  // can only recover by manually clearing cookies (issue #288). Copy the
  // refreshed cookies onto whatever response we hand back to fix that.
  const withRefreshedCookies = <T extends NextResponse>(response: T): T => {
    supabaseResponse.cookies.getAll().forEach((cookie) => {
      response.cookies.set(cookie);
    });
    return response;
  };

  const { pathname } = request.nextUrl;

  // Auth pages - redirect to dashboard if already logged in.
  // Exception: when an invite token is in the query string we
  // send the already-signed-in user to /join/<token> instead so
  // they can accept the invitation in one click. Without this,
  // a forwarded invite link to someone who's already signed in
  // would silently drop them on /dashboard.
  if (
    user &&
    (pathname === '/login' ||
      pathname === '/signup' ||
      pathname === '/forgot-password')
  ) {
    const url = request.nextUrl.clone();
    const inviteToken = request.nextUrl.searchParams.get('invite');
    if (inviteToken && (pathname === '/login' || pathname === '/signup')) {
      url.pathname = `/join/${encodeURIComponent(inviteToken)}`;
      url.search = '';
    } else {
      url.pathname = '/dashboard';
      url.search = '';
    }
    return withRefreshedCookies(NextResponse.redirect(url));
  }

  // Protected pages - redirect to login if not authenticated
  const protectedPaths = [
    '/dashboard',
    '/inbox',
    '/contacts',
    '/pipelines',
    '/broadcasts',
    '/automations',
    '/flows',
    '/agents',
    '/cardapio',
    '/financeiro',
    '/avaliacoes',
    '/notifications',
    '/settings',
  ];
  if (
    !user &&
    protectedPaths.some(
      (path) => pathname === path || pathname.startsWith(`${path}/`)
    )
  ) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    return withRefreshedCookies(NextResponse.redirect(url));
  }

  // Default-deny session guard on all internal `/api/*` routes.
  // Explicitly exempts external HMAC webhooks (Meta WhatsApp, Mercado Pago),
  // public menu/catalog feeds (`/api/public/*`), API-key endpoints (`/api/v1/*`),
  // secret-authenticated cron endpoints, and invitation peek/redeem routes.
  if (
    !user &&
    pathname.startsWith('/api/') &&
    !isNonSessionApiPath(pathname)
  ) {
    return withRefreshedCookies(
      NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    );
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|produtos/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|html|xml|txt)$).*)',
  ],
};
