import type { MetadataRoute } from 'next';

/**
 * Blocks search-engine indexing and automated crawlers on all private CRM
 * pages and internal API endpoints while explicitly allowing `/api/public/`
 * so Meta Catalog and site cardápio readers that obey RFC 9309 robots.txt
 * can always fetch `/api/public/meta-catalog.csv` and `/api/public/cardapio`.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/api/public/'],
        disallow: [
          '/api/',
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
          '/join/',
          '/login',
          '/signup',
          '/forgot-password',
        ],
      },
    ],
  };
}
