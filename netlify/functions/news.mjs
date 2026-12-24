import { getStore } from "@netlify/blobs";

const STORE_NAME = "kargiligundem";
const ITEM_STORE_KEY = "news-items";
const CATEGORY_STORE_KEY = "news-categories";

export default async (request) => {
  const store = getStore({ name: STORE_NAME, consistency: 'strong' });

  if (request.method === "GET") {
    const xId = new URL(request.url).searchParams.get('x');
    if (xId !== null) return getXText(xId);
    return jsonResponse(await readState(store));
  }

  if (!isAuthorized(request)) {
    return jsonResponse({ message: "Yetkisiz istek." }, 401);
  }

  const payload = await safeJson(request);

  if (request.method === "POST" && payload?.resource === "check") {
    return jsonResponse({ ok: true });
  }

  if (request.method === "POST") {
    if (payload?.resource === "category") {
      return handleCreateCategory(store, payload);
    }
    if (payload?.resource === "followup") {
      return handleCreateFollowup(store, payload);
    }

    return handleCreateItem(store, payload);
  }

  if (request.method === "PUT") {
    if (payload?.resource === "order") {
      return handleMoveItem(store, payload);
    }
    if (payload?.resource === "category") {
      return handleUpdateCategory(store, payload);
    }
    if (payload?.resource === "followup") {
      return handleUpdateFollowup(store, payload);
    }

    return handleUpdateItem(store, payload);
  }

  if (request.method === "DELETE") {
    if (payload?.resource === "category") {
      return handleDeleteCategory(store, payload);
    }
    if (payload?.resource === "followup") {
      return handleDeleteFollowup(store, payload);
    }

    return handleDeleteItem(store, payload);
  }

  return jsonResponse({ message: "Method desteklenmiyor." }, 405);
};

// Use X's public oEmbed response. Never accept a remote URL from the caller.
async function getXText(id) {
  if (!/^\d{1,25}$/.test(id)) return jsonResponse({ message: 'Geçersiz gönderi.' }, 400);
  // An optional X API app token provides long-post text when available.
  const token = process.env.X_BEARER_TOKEN;
  if (token) {
    try {
      const endpoint = new URL(`https://api.x.com/2/tweets/${id}`);
      endpoint.searchParams.set('tweet.fields', 'note_tweet,text,author_id');
      endpoint.searchParams.set('expansions', 'author_id');
      endpoint.searchParams.set('user.fields', 'name');
      const response = await fetch(endpoint, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5000),
      });
      if (response.ok) {
        const data = await response.json();
        const text = data.data?.note_tweet?.text || data.data?.text;
        if (typeof text === 'string' && text.trim()) {
          const author = data.includes?.users?.find((user) => user.id === data.data.author_id)?.name || '';
          return jsonResponse({ text, author });
        }
      }
    } catch { /* Fall back to public oEmbed. */ }
  }
  // Public X embed data can include text and photos missing from oEmbed.
  try {
    const endpoint = new URL('https://cdn.syndication.twimg.com/tweet-result');
    const embedToken = (Number(id) / 1e15 * Math.PI).toString(36).replace(/(0+|\.)/g, '');
    endpoint.searchParams.set('id', id);
    endpoint.searchParams.set('token', embedToken);
    endpoint.searchParams.set('lang', 'tr');
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(5000) });
    if (response.ok) {
      const data = await response.json();
      const text = data.note_tweet?.note_tweet_results?.result?.text || data.note_tweet?.text || data.text;
      const media = Array.isArray(data.mediaDetails) ? data.mediaDetails : (data.photos || []);
      const photos = media.filter((entry) => !entry.type || entry.type === 'photo')
        .map((entry) => entry.media_url_https || entry.url).filter((url) => typeof url === 'string' && url.startsWith('https://pbs.twimg.com/'));
      if (typeof text === 'string' && text.trim()) {
        return jsonResponse({ text, author: data.user?.name || '', photos });
      }
    }
  } catch { /* Continue with oEmbed. */ }
  const endpoint = new URL('https://publish.twitter.com/oembed');
  endpoint.searchParams.set('url', `https://twitter.com/i/web/status/${id}`);
  endpoint.searchParams.set('omit_script', 'true');
  endpoint.searchParams.set('dnt', 'true');
  try {
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return jsonResponse({ message: 'Gönderi metni alınamadı.' }, 502);
    const data = await response.json();
    if (typeof data.html !== 'string') return jsonResponse({ message: 'Gönderi metni bulunamadı.' }, 404);
    return jsonResponse({ html: data.html, author: typeof data.author_name === 'string' ? data.author_name : '' });
  } catch {
    return jsonResponse({ message: 'Gönderi metni alınamadı.' }, 502);
  }
}

async function handleMoveItem(store, payload) {
  if (typeof payload?.id !== 'string' || !['up', 'down'].includes(payload.direction)) {
    return jsonResponse({ message: 'Geçersiz sıralama isteği.' }, 400);
  }
  const state = await readState(store);
  const from = state.items.findIndex((item) => item.id === payload.id);
  if (from < 0) return jsonResponse({ message: 'Haber bulunamadı.' }, 404);
  const to = from + (payload.direction === 'up' ? -1 : 1);
  if (to < 0 || to >= state.items.length) {
    return jsonResponse({ message: 'Haber bu yönde taşınamaz.' }, 400);
  }
  [state.items[from], state.items[to]] = [state.items[to], state.items[from]];
  await store.setJSON(ITEM_STORE_KEY, state.items);
  return jsonResponse(state);
}

async function handleCreateCategory(store, payload) {
  const name = payload?.name?.trim();

  if (!name) {
    return jsonResponse({ message: "Kategori adi gerekli." }, 400);
  }

  const state = await readState(store);
  if (state.categories.some((entry) => entry.name.toLocaleLowerCase('tr-TR') === name.toLocaleLowerCase('tr-TR'))) {
    return jsonResponse({ message: "Bu kategori zaten mevcut." }, 409);
  }
  state.categories.unshift({
    id: crypto.randomUUID(),
    name,
  });

  await writeState(store, state);
  return jsonResponse(state, 201);
}

async function handleUpdateCategory(store, payload) {
  const categoryId = payload?.id?.trim();
  const name = payload?.name?.trim();

  if (!categoryId || !name) {
    return jsonResponse({ message: "Kategori guncelleme icin gecerli veri gerekli." }, 400);
  }

  const state = await readState(store);
  const category = state.categories.find((entry) => entry.id === categoryId);

  if (!category) {
    return jsonResponse({ message: "Kategori bulunamadi." }, 404);
  }

  if (state.categories.some((entry) => entry.id !== categoryId && entry.name.toLocaleLowerCase('tr-TR') === name.toLocaleLowerCase('tr-TR'))) {
    return jsonResponse({ message: "Bu kategori adı zaten kullanılıyor." }, 409);
  }
  category.name = name;

  await writeState(store, state);
  return jsonResponse(state);
}

async function handleDeleteCategory(store, payload) {
  const categoryId = payload?.id?.trim();

  if (!categoryId) {
    return jsonResponse({ message: "Silinecek kategori eksik." }, 400);
  }

  const state = await readState(store);
  const exists = state.categories.some((entry) => entry.id === categoryId);

  if (!exists) {
    return jsonResponse({ message: "Kategori bulunamadi." }, 404);
  }
  if (state.categories.length <= 1) {
    return jsonResponse({ message: "En az bir kategori kalmalı." }, 409);
  }

  state.categories = state.categories.filter((entry) => entry.id !== categoryId);
  state.items = state.items.map((item) =>
    item.categoryId === categoryId ? { ...item, categoryId: "" } : item
  );

  await writeState(store, state);
  return jsonResponse(state);
}

async function handleCreateItem(store, payload) {
  const categoryId = payload?.categoryId?.trim();
  const link = normalizeUrl(payload?.link?.trim() ?? "");

  if (!categoryId || !isValidNewsUrl(link)) {
    return jsonResponse({ message: "Gecerli kategori ve haber baglantisi gerekli." }, 400);
  }

  const state = await readState(store);

  if (!state.categories.some((category) => category.id === categoryId)) {
    return jsonResponse({ message: "Kategori bulunamadi." }, 404);
  }

  state.items.unshift({
    id: crypto.randomUUID(),
    categoryId,
    title: payload?.title?.trim() ?? "",
    text: typeof payload?.text === 'string' ? payload.text.trim() : '',
    link,
    followups: [],
    createdAt: new Date().toISOString(),
  });

  await writeState(store, state);
  return jsonResponse(state, 201);
}

async function handleUpdateItem(store, payload) {
  const itemId = payload?.id?.trim();
  const categoryId = payload?.categoryId?.trim();
  const link = normalizeUrl(payload?.link?.trim() ?? "");

  if (!itemId || !categoryId || !isValidNewsUrl(link)) {
    return jsonResponse({ message: "Guncelleme icin gecerli veri gerekli." }, 400);
  }

  const state = await readState(store);
  const itemIndex = state.items.findIndex((item) => item.id === itemId);

  if (itemIndex === -1) {
    return jsonResponse({ message: "Kayit bulunamadi." }, 404);
  }

  if (!state.categories.some((category) => category.id === categoryId)) {
    return jsonResponse({ message: "Kategori bulunamadi." }, 404);
  }

  state.items[itemIndex] = {
    ...state.items[itemIndex],
    categoryId,
    title: payload?.title?.trim() ?? "",
    text: typeof payload?.text === 'string' ? payload.text.trim() : (state.items[itemIndex].text || ''),
    link,
    followups: Array.isArray(state.items[itemIndex].followups) ? state.items[itemIndex].followups : [],
    updatedAt: new Date().toISOString(),
  };

  await writeState(store, state);
  return jsonResponse(state);
}

async function handleCreateFollowup(store, payload) {
  const itemId = payload?.itemId?.trim();
  const link = normalizeUrl(payload?.link?.trim() ?? "");
  if (!itemId || !isValidNewsUrl(link)) {
    return jsonResponse({ message: "Gecerli haber baglantisi gerekli." }, 400);
  }
  const state = await readState(store);
  const item = state.items.find((entry) => entry.id === itemId);
  if (!item) return jsonResponse({ message: "Ana haber bulunamadi." }, 404);
  item.followups = Array.isArray(item.followups) ? item.followups : [];
  item.followups.unshift({ id: crypto.randomUUID(), title: payload?.title?.trim() ?? "", text: typeof payload?.text === 'string' ? payload.text.trim() : '', link, createdAt: new Date().toISOString() });
  await writeState(store, state);
  return jsonResponse(state, 201);
}

async function handleUpdateFollowup(store, payload) {
  const itemId = payload?.itemId?.trim();
  const followupId = payload?.followupId?.trim();
  const link = normalizeUrl(payload?.link?.trim() ?? "");
  if (!itemId || !followupId || !isValidNewsUrl(link)) {
    return jsonResponse({ message: "Guncelleme icin gecerli haber bilgileri gerekli." }, 400);
  }
  const state = await readState(store);
  const item = state.items.find((entry) => entry.id === itemId);
  const followup = item?.followups?.find((entry) => entry.id === followupId);
  if (!followup) return jsonResponse({ message: "Devam haberi bulunamadi." }, 404);
  Object.assign(followup, { title: payload?.title?.trim() ?? "", ...(typeof payload?.text === 'string' ? { text:payload.text.trim() } : {}), link, updatedAt: new Date().toISOString() });
  await writeState(store, state);
  return jsonResponse(state);
}

async function handleDeleteFollowup(store, payload) {
  const itemId = payload?.itemId?.trim();
  const followupId = payload?.followupId?.trim();
  if (!itemId || !followupId) return jsonResponse({ message: "Silinecek haber bilgisi eksik." }, 400);
  const state = await readState(store);
  const item = state.items.find((entry) => entry.id === itemId);
  if (!item || !Array.isArray(item.followups)) return jsonResponse({ message: "Devam haberi bulunamadi." }, 404);
  const before = item.followups.length;
  item.followups = item.followups.filter((entry) => entry.id !== followupId);
  if (before === item.followups.length) return jsonResponse({ message: "Devam haberi bulunamadi." }, 404);
  await writeState(store, state);
  return jsonResponse(state);
}

async function handleDeleteItem(store, payload) {
  const itemId = payload?.id?.trim();

  if (!itemId) {
    return jsonResponse({ message: "Silinecek kayit bilgisi eksik." }, 400);
  }

  const state = await readState(store);
  const filteredItems = state.items.filter((item) => item.id !== itemId);

  if (filteredItems.length === state.items.length) {
    return jsonResponse({ message: "Kayit bulunamadi." }, 404);
  }

  state.items = filteredItems;

  await writeState(store, state);
  return jsonResponse(state);
}

async function readState(store) {
  const [items, categories] = await Promise.all([
    store.get(ITEM_STORE_KEY, { type: "json" }),
    store.get(CATEGORY_STORE_KEY, { type: "json" }),
  ]);

  const savedCategories = Array.isArray(categories) ? categories : [];
  return {
    items: Array.isArray(items) ? items : [],
    categories: savedCategories.length ? savedCategories : [
      { id: "hariciye", name: "Hariciye" },
      { id: "dahiliye", name: "Dahiliye" },
    ],
  };
}

async function writeState(store, state) {
  await store.setJSON(ITEM_STORE_KEY, state.items);
  await store.setJSON(CATEGORY_STORE_KEY, state.categories);
}

function isAuthorized(request) {
  const adminKey = Netlify.env.get("NEWS_ADMIN_KEY");

  if (!adminKey) {
    return false;
  }

  return request.headers.get("x-admin-key") === adminKey;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

async function safeJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function normalizeUrl(value) {
  if (!value) {
    return "";
  }

  if (value.startsWith("http://") || value.startsWith("https://")) {
    return value;
  }

  return `https://${value}`;
}

function isValidNewsUrl(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && Boolean(url.hostname);
  } catch {
    return false;
  }
}
