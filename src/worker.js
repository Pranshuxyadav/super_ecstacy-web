// Cloudflare Worker: GET /api/reels (static files are served from ./public)
// Instagram API with Unified Login (graph.facebook.com, system-user token).
// Needs:
//   secret   IG_TOKEN    - system-user access token (never expires, so no refresh needed)
//   variable IG_USER_ID  - your Instagram professional account ID
//   KV binding IG_KV     - used to cache the result for an hour
const API = 'https://graph.facebook.com/v26.0';
const HOUR = 3600e3;

const get = async (url) => {
  const r = await fetch(url);
  if (!r.ok) {
    // Meta error bodies describe the problem and never echo the token.
    let why = '';
    try { why = (await r.json()).error.message; } catch (e) {}
    throw new Error('Instagram returned ' + r.status + (why ? ': ' + why : ''));
  }
  return r.json();
};
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': status === 200 ? 'public, max-age=600' : 'no-store' },
});

async function handleReels(env) {
  if (!env.IG_TOKEN || !env.IG_USER_ID || !env.IG_KV) return json({ error: 'not configured' }, 503);
  const now = Date.now();
  const cache = await env.IG_KV.get('cache', 'json');
  if (cache && now - cache.updated < HOUR) return json(cache);

  try {
    const t = encodeURIComponent(env.IG_TOKEN);
    const id = encodeURIComponent(env.IG_USER_ID);
    const profile = await get(`${API}/${id}?fields=username,followers_count,media_count&access_token=${t}`);
    const fields = 'caption,media_type,media_product_type,media_url,thumbnail_url,permalink,like_count,comments_count,timestamp';
    let url = `${API}/${id}/media?fields=${fields}&limit=50&access_token=${t}`;
    const all = [];
    for (let page = 0; url && page < 10; page++) {
      const res = await get(url);
      all.push(...res.data);
      url = res.paging && res.paging.next;
    }
    // Only real reels; if the account has none, fall back to every post.
    const reels = all.filter((m) => m.media_product_type === 'REELS');
    const pool = reels.length ? reels : all;
    const score = (m) => (m.like_count || 0) + (m.comments_count || 0);
    const posts = pool.sort((a, b) => score(b) - score(a)).slice(0, 6).map((m) => ({
      caption: m.caption || '',
      permalink: m.permalink,
      image: m.thumbnail_url || (m.media_type !== 'VIDEO' ? m.media_url : null),
      likes: m.like_count ?? null,
      comments: m.comments_count || 0,
    }));
    const out = { updated: now, followers: profile.followers_count, mediaCount: profile.media_count, posts };
    await env.IG_KV.put('cache', JSON.stringify(out));
    return json(out);
  } catch (e) {
    console.log(e.message);
    return cache ? json(cache) : json({ error: 'unavailable' }, 502);
  }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/reels' && request.method === 'GET') return handleReels(env);
    return env.ASSETS.fetch(request);
  },
};
