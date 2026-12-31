interface SiteEnv {
  ASSETS: Fetcher;
}

export default {
  async fetch(request: Request, env: SiteEnv): Promise<Response> {
    const url = new URL(request.url);

    // Canonical apex redirect: consolidate www.tradingiceberg.com -> https://tradingiceberg.com (HTTP 301)
    if (url.hostname.toLowerCase() === 'www.tradingiceberg.com') {
      url.protocol = 'https:';
      url.hostname = 'tradingiceberg.com';
      return new Response(null, {
        status: 301,
        headers: {
          Location: url.toString(),
          'Cache-Control': 'public, max-age=86400',
          'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
        },
      });
    }

    return env.ASSETS.fetch(request);
  },
};
