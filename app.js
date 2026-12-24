const $ = (selector, root = document) => root.querySelector(selector);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
const DEFAULT_CATEGORIES = [
  { id:'hariciye', name:'Hariciye' },
  { id:'dahiliye', name:'Dahiliye' },
];
const FEED_CACHE_KEY = 'gundem-feed-cache-v1';
let state = { items:[], categories:DEFAULT_CATEGORIES };
let activeCategory = '';
let adminKey = '';const $ = (selector, root = document) => root.querySelector(selector);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
const DEFAULT_CATEGORIES = [
  { id:'hariciye', name:'Hariciye' },
  { id:'dahiliye', name:'Dahiliye' },
];
const FEED_CACHE_KEY = 'gundem-feed-cache-v1';
let state = { items:[], categories:DEFAULT_CATEGORIES };
let activeCategory = '';
let adminKey = '';
let twitterWidgetsPromise;
let xPreviewObserver;
let orderSaving = false;
let navigationCleanup;
const xTextRequests = new Map();

function readCachedState() {
  try {
    const cached = JSON.parse(localStorage.getItem(FEED_CACHE_KEY));
    if (!Array.isArray(cached?.items)) return null;
    return {
      items:cached.items,
      categories:Array.isArray(cached.categories) && cached.categories.length ? cached.categories : DEFAULT_CATEGORIES,
    };
  } catch {
    return null;
  }
}

function cacheState() {
  try { localStorage.setItem(FEED_CACHE_KEY, JSON.stringify(state)); }
  catch { /* Private browsing or full storage: continue without a cache. */ }
}

async function request(method = 'GET', payload) {
  const headers = {};
  if (method !== 'GET') headers['content-type'] = 'application/json';
  if (method !== 'GET' && adminKey) headers['x-admin-key'] = adminKey;
  const response = await fetch('/.netlify/functions/news', { method, headers, cache:'no-store', ...(payload ? { body:JSON.stringify(payload) } : {}) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.message || `İstek tamamlanamadı (${response.status}).`);
  return result;
}

function validUrl(value) {
  try { const url = new URL(value); return ['http:','https:'].includes(url.protocol); } catch { return false; }
}
function isXPost(value) {
  try { const url = new URL(value); return ['x.com','www.x.com','twitter.com','www.twitter.com'].includes(url.hostname) && /\/status\/\d+/.test(url.pathname); } catch { return false; }
}
function displayTitle(item) { return item.title?.trim() || (isXPost(item.link) ? 'X gönderisi' : 'Başlıksız haber'); }
function setError(message = '') { const el = $('#errorMessage'); el.textContent = message; el.classList.toggle('hidden', !message); }
function toast(message) { const el = $('#toast'); el.textContent = message; el.classList.add('show'); clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.remove('show'), 2300); }
function categories() { return state.categories?.length ? state.categories : DEFAULT_CATEGORIES; }

function renderFilters() {
  const list = categories();
  if (activeCategory && !list.some((category) => category.id === activeCategory)) activeCategory = '';
  $('#filters').innerHTML = `<button class="filter ${!activeCategory?'active':''}" data-filter="">Hepsi</button>${list.map((category) => `<button class="filter ${activeCategory===category.id?'active':''}" data-filter="${esc(category.id)}">${esc(category.name)}</button>`).join('')}`;
  $('#filters').querySelectorAll('[data-filter]').forEach((button) => button.onclick = () => { activeCategory = button.dataset.filter; renderFilters(); renderFeed(); });
  const previousValue = $('#category').value;
  $('#category').innerHTML = list.map((category) => `<option value="${esc(category.id)}">${esc(category.name)}</option>`).join('');
  if (list.some((category) => category.id === previousValue)) $('#category').value = previousValue;
  else if (list.length) $('#category').value = list[0].id;
  if (adminKey) renderCategories();
}

function safeLink(url, label, className = 'story-link') {
  if (!validUrl(url)) return '';
  return `<a class="${className}" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label || url)} ↗</a>`;
}

function xPostId(value) {
  try { return new URL(value).pathname.match(/\/status\/(\d+)/)?.[1] || ''; }
  catch { return ''; }
}

function loadTwitterWidgets() {
  if (window.twttr?.widgets) return Promise.resolve(window.twttr);
  if (twitterWidgetsPromise) return twitterWidgetsPromise;

  twitterWidgetsPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://platform.twitter.com/widgets.js';
    script.onload = () => {
      const twitter = window.twttr;
      if (typeof twitter?.ready === 'function') {
        twitter.ready(() => twitter.widgets ? resolve(twitter) : reject(new Error('X gönderi aracı başlatılamadı.')));
      } else if (twitter?.widgets) {
        resolve(twitter);
      } else {
        reject(new Error('X gönderi aracı yüklenemedi.'));
      }
    };
    script.onerror = () => reject(new Error('X ön izlemesi yüklenemedi.'));
    document.head.append(script);
  }).catch((error) => {
    twitterWidgetsPromise = null;
    throw error;
  });

  return twitterWidgetsPromise;
}

function readerMarkup(text, link, isX = false) {
  return `<div class="inline-reader"><div class="reader-text is-collapsed">${esc(text)}</div><button type="button" class="reader-toggle" aria-expanded="false" hidden>Daha fazla göster</button><div class="reader-source">${safeLink(link, isX?'Orijinal gönderiyi aç':'Orijinal haberi aç')}</div></div>`;
}

function measureReaders(root) {
  requestAnimationFrame(() => {
    root.querySelectorAll('.inline-reader').forEach((reader) => {
      const text = reader.querySelector('.reader-text');
      const button = reader.querySelector('.reader-toggle');
      if (button.getAttribute('aria-expanded') === 'true') return;
      button.hidden = text.scrollHeight <= text.clientHeight + 1;
    });
  });
}

function extractXText(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const paragraph = doc.querySelector('blockquote p');
  if (!paragraph) return '';
  paragraph.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  return paragraph.textContent.trim();
}

function withTimeout(promise, milliseconds) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Yükleme zaman aşımına uğradı.')), milliseconds); }),
  ]).finally(() => clearTimeout(timer));
}

async function showNativeX(preview, id, link) {
  preview.classList.remove('x-embed-failed');
  preview.innerHTML = '<span class="x-loading">X gönderisi yükleniyor…</span><div class="embed-slot"></div>';
  const slot = preview.querySelector('.embed-slot');
  try {
    const twitter = await withTimeout(loadTwitterWidgets(), 12000);
    const post = await withTimeout(twitter.widgets.createTweet(id, slot, {
      theme:'dark', dnt:true, lang:'tr', conversation:'none',
    }), 15000);
    if (!post) throw new Error('Gönderi görüntülenemedi.');
    preview.querySelector('.x-loading')?.remove();
    preview.dataset.xLoaded = 'true';
  } catch {
    twitterWidgetsPromise = null;
    preview.classList.add('x-embed-failed');
    preview.innerHTML = `<span>X gönderisi yüklenemedi.</span> <button type="button" class="reader-toggle" data-retry-x>Tekrar dene</button> ${safeLink(link, 'Orijinal gönderiyi aç', 'x-fallback-link')}`;
  }
}

async function loadXPreview(preview) {
  if (preview.dataset.xLoading || preview.dataset.xLoaded) return;
  const link = preview.dataset.xUrl;
  const id = xPostId(link || '');
  if (!id) return;
  preview.dataset.xLoading = 'true';
  preview.innerHTML = '<span class="x-loading">X gönderisi yükleniyor…</span>';
  try {
    if (!xTextRequests.has(id)) {
      const pending = withTimeout(fetch(`/.netlify/functions/news?x=${encodeURIComponent(id)}`), 6000)
        .then((response) => { if (!response.ok) throw new Error('X metni alınamadı.'); return response.json(); })
        .then((data) => ({ text:typeof data.text === 'string' ? data.text : extractXText(data.html || ''), author:data.author || '' }))
        .catch((error) => { xTextRequests.delete(id); throw error; });
      xTextRequests.set(id, pending);
    }
    const { text, author } = await xTextRequests.get(id);
    if (!text) throw new Error('X metni bulunamadı.');
    preview.innerHTML = `${author?`<div class="reader-author">${esc(author)}</div>`:''}${readerMarkup(text, link, true)}<button type="button" class="reader-media" data-show-embed>Gönderi görselini göster</button><div class="embed-slot"></div>`;
    measureReaders(preview);
    preview.dataset.xLoaded = 'true';
  } catch {
    xTextRequests.delete(id);
    await showNativeX(preview, id, link);
  } finally {
    delete preview.dataset.xLoading;
  }
}

function bindReaders(root) {
  measureReaders(root);
  root.onclick = async (event) => {
    const retry = event.target.closest('[data-retry-x]');
    if (retry) {
      const preview = retry.closest('[data-x-preview]');
      delete preview.dataset.xLoaded;
      await loadXPreview(preview);
      return;
    }
    const toggle = event.target.closest('.reader-toggle');
    if (toggle) {
      const text = toggle.closest('.inline-reader').querySelector('.reader-text');
      const expanded = toggle.getAttribute('aria-expanded') !== 'true';
      text.classList.toggle('is-collapsed', !expanded);
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.textContent = expanded ? 'Daha az göster' : 'Daha fazla göster';
      return;
    }
    const button = event.target.closest('[data-show-embed]');
    if (!button) return;
    const preview = button.closest('[data-x-preview]');
    const slot = preview.querySelector('.embed-slot');
    if (slot.childElementCount) { slot.replaceChildren(); button.textContent = 'Gönderi görselini göster'; return; }
    button.disabled = true;
    try {
      const twitter = await loadTwitterWidgets();
      const post = await twitter.widgets.createTweet(xPostId(preview.dataset.xUrl), slot, {theme:'dark', dnt:true, lang:'tr', conversation:'none'});
      if (!post) throw new Error('Görsel yüklenemedi.');
      button.textContent = 'Görseli gizle';
    } catch { slot.replaceChildren(); toast('X görseli yüklenemedi.'); }
    finally { button.disabled = false; }
  };
}

window.addEventListener('resize', () => measureReaders($('#feed')), { passive:true });

function observeXPreviews(root) {
  const previews = root.querySelectorAll('[data-x-preview]:not([data-x-loading]):not([data-x-loaded])');
  if (!previews.length) return;

  if (!('IntersectionObserver' in window)) {
    previews.forEach(loadXPreview);
    return;
  }

  xPreviewObserver ??= new IntersectionObserver((entries, observer) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      observer.unobserve(entry.target);
      loadXPreview(entry.target);
    });
  }, { rootMargin:'240px 0px' });
  previews.forEach((preview) => xPreviewObserver.observe(preview));
}

function renderFollowups(item, canManage) {
  const list = Array.isArray(item.followups) ? item.followups : [];
  const entries = list.map((entry) => `<div class="follow"><h4>${esc(displayTitle(entry))}</h4>${entry.text?.trim()?readerMarkup(entry.text, entry.link, isXPost(entry.link)):isXPost(entry.link)?`<div class="post-preview follow-preview" data-x-preview data-x-url="${esc(entry.link)}"><a href="${esc(entry.link)}" target="_blank" rel="noopener noreferrer">Orijinal gönderiyi aç</a></div>`:`<div class="follow-preview-text">${safeLink(entry.link,'Orijinal haberi aç','follow-link')}</div>`}${canManage?`<div class="follow-edit"><button class="mini" data-edit-follow="${esc(item.id)}|${esc(entry.id)}">Düzenle</button><button class="mini danger" data-delete-follow="${esc(item.id)}|${esc(entry.id)}">Sil</button></div>`:''}</div>`).join('');
  return `${list.length?`<div class="followups"><div class="follow-title">HABERİN DEVAMI · ${list.length}</div>${entries}</div>`:''}${canManage?`<div class="follow-admin"><div class="follow-title">BU HABERLE İLGİLİ DEVAM HABERİ EKLE</div><form class="follow-form" data-follow-form="${esc(item.id)}"><input name="title" maxlength="240" placeholder="Başlık (isteğe bağlı)"><input name="link" type="url" placeholder="https://kaynak.com/devam-haberi" required><textarea name="text" rows="3" placeholder="Paylaşma hakkınız olan haber metni (isteğe bağlı)"></textarea><button>Devam haberi ekle</button></form></div>`:''}`;
}

function renderAdminItems() {
  const items = state.items;
  $('#adminCount').textContent = `${items.length} haber`;
  $('#adminList')?.remove();
  if (!items.length) return;
  const list = document.createElement('div');
  list.id = 'adminList';
  list.innerHTML = items.map((item, index) => `<div class="admin-story"><div><b>${esc(displayTitle(item))}</b><small>${esc(categories().find((c)=>c.id===item.categoryId)?.name || 'Kategorisiz')}</small></div><div class="admin-story-actions"><button class="mini" data-move-item="${esc(item.id)}" data-direction="up" ${index === 0 || orderSaving ? 'disabled' : ''}>↑ Yukarı</button><button class="mini" data-move-item="${esc(item.id)}" data-direction="down" ${index === items.length - 1 || orderSaving ? 'disabled' : ''}>↓ Aşağı</button><button class="mini" data-edit-item="${esc(item.id)}">Düzenle</button><button class="mini danger" data-delete-item="${esc(item.id)}">Sil</button></div></div>`).join('');
  $('#editor').append(list);
  list.querySelectorAll('[data-edit-item]').forEach((button) => button.onclick = () => editItem(button.dataset.editItem));
  list.querySelectorAll('[data-delete-item]').forEach((button) => button.onclick = () => deleteItem(button.dataset.deleteItem));
  list.querySelectorAll('[data-move-item]').forEach((button) => button.onclick = () => moveItem(button.dataset.moveItem, button.dataset.direction));
}

async function moveItem(id, direction) {
  if (orderSaving) return;
  const from = state.items.findIndex((item) => item.id === id);
  const to = from + (direction === 'up' ? -1 : 1);
  if (from < 0 || to < 0 || to >= state.items.length) return;
  const previous = state.items.slice();
  [state.items[from], state.items[to]] = [state.items[to], state.items[from]];
  orderSaving = true;
  render();
  let needsRender = true;
  try {
    const saved = await request('PUT', {resource:'order', id, direction});
    needsRender = JSON.stringify(state) !== JSON.stringify(saved);
    state = saved;
    cacheState();
    setError();
    toast('Haber sırası kaydedildi.');
  } catch (error) {
    state.items = previous;
    setError(error.message);
  } finally {
    orderSaving = false;
    if (needsRender) render();
    else renderAdminItems();
    const buttons = [...(document.querySelectorAll('#adminList [data-move-item]'))];
    const next = buttons.find((button) => button.dataset.moveItem === id && button.dataset.direction === direction && !button.disabled)
      || buttons.find((button) => button.dataset.moveItem === id && !button.disabled);
    next?.focus({preventScroll:true});
  }
}

function renderCategories() {
  const container = $('#categoryList');
  if (!container) return;
  container.innerHTML = categories().map((category) => `<div class="category-row"><span>${esc(category.name)}</span><div><button class="mini" data-rename-category="${esc(category.id)}">Düzenle</button><button class="mini danger" data-delete-category="${esc(category.id)}">Sil</button></div></div>`).join('');
  container.querySelectorAll('[data-rename-category]').forEach((button) => button.onclick = () => renameCategory(button.dataset.renameCategory));
  container.querySelectorAll('[data-delete-category]').forEach((button) => button.onclick = () => deleteCategory(button.dataset.deleteCategory));
}

function renderFeed() {
  const items = state.items.filter((item) => !activeCategory || item.categoryId===activeCategory);
  $('#feedTitle').textContent = 'Son haberler';
  $('#empty').classList.toggle('hidden', items.length > 0);
  renderStoryIndex(items);
  $('#feed').innerHTML = items.map((item) => {
    const category = categories().find((entry) => entry.id === item.categoryId)?.name || 'Kategorisiz';
    const canManage = Boolean(adminKey);
    const preview = item.text?.trim() ? readerMarkup(item.text, item.link, isXPost(item.link)) : isXPost(item.link)
      ? `<div class="post-preview" data-x-preview data-x-url="${esc(item.link)}"><a href="${esc(item.link)}" target="_blank" rel="noopener noreferrer">Orijinal gönderiyi aç</a></div>`
      : safeLink(item.link, 'Haberi aç ↗');
    return `<article id="story-${esc(item.id)}" class="story" tabindex="-1"><div class="story-meta"><span class="tag">${esc(category)}</span></div>${canManage?`<div class="story-actions"><button class="mini" data-edit-item="${esc(item.id)}">Düzenle</button><button class="mini danger" data-delete-item="${esc(item.id)}">Sil</button></div>`:''}<h3 class="story-title">${esc(displayTitle(item))}</h3><div class="story-preview">${preview}</div>${renderFollowups(item,canManage)}</article>`;
  }).join('');
  $('#feed').querySelectorAll('[data-edit-item]').forEach((button) => button.onclick = () => editItem(button.dataset.editItem));
  $('#feed').querySelectorAll('[data-delete-item]').forEach((button) => button.onclick = () => deleteItem(button.dataset.deleteItem));
  $('#feed').querySelectorAll('[data-follow-form]').forEach((form) => form.onsubmit = (event) => addFollowup(event,form));
  $('#feed').querySelectorAll('[data-delete-follow]').forEach((button) => button.onclick = () => deleteFollowup(button.dataset.deleteFollow));
  $('#feed').querySelectorAll('[data-edit-follow]').forEach((button) => button.onclick = () => editFollowup(button.dataset.editFollow));
  bindReaders($('#feed'));
  observeXPreviews($('#feed'));
  $('#storyIndexList').querySelectorAll('[data-story-target]').forEach((link) => link.onclick = (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const target = document.getElementById(`story-${link.dataset.storyTarget}`);
    if (!target) return;
    navigateToStory(target);
  });
}

function navigateToStory(target) {
  navigationCleanup?.();
  let observer, timer, frame;
  const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
  const cleanup = () => {
    observer?.disconnect();
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    events.forEach((event) => window.removeEventListener(event, cleanup));
    document.documentElement.classList.remove('aligning-story');
    if (navigationCleanup === cleanup) navigationCleanup = null;
  };
  const align = () => {
    if (!target.isConnected) return cleanup();
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => target.scrollIntoView({behavior:'instant', block:'start'}));
  };
  navigationCleanup = cleanup;
  document.documentElement.classList.add('aligning-story');
  target.focus({preventScroll:true});
  history.replaceState(null, '', `#${target.id}`);
  // X previews reserve their space before loading; correct other layout changes briefly.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (navigationCleanup !== cleanup) return;
    align();
    if ('ResizeObserver' in window) {
      observer = new ResizeObserver(align);
      observer.observe($('#feed'));
      observer.observe($('#storyIndex'));
    }
    events.forEach((event) => window.addEventListener(event, cleanup, {passive:true}));
    timer = setTimeout(cleanup, 1500);
  }));
}

function renderStoryIndex(items) {
  const section = $('#storyIndex');
  const list = $('#storyIndexList');
  section.classList.toggle('hidden', items.length === 0);
  $('#storyIndexCount').textContent = `${items.length} haber`;
  list.innerHTML = items.map((item) => {
    const category = categories().find((entry) => entry.id === item.categoryId)?.name || 'Kategorisiz';
    return `<li><div class="story-index-row"><div><a class="story-index-title" href="#story-${esc(item.id)}" data-story-target="${esc(item.id)}">${esc(displayTitle(item))}</a><span class="story-index-category">${esc(category)}</span></div><a class="story-index-go" href="#story-${esc(item.id)}" data-story-target="${esc(item.id)}">Git</a></div></li>`;
  }).join('');
}

function render() { renderFilters(); renderFeed(); if (adminKey) renderAdminItems(); }
async function load() {
  try {
    const incoming = await request();
    const fresh = { items:Array.isArray(incoming.items)?incoming.items:[], categories:Array.isArray(incoming.categories)&&incoming.categories.length?incoming.categories:DEFAULT_CATEGORIES };
    const changed = JSON.stringify(state) !== JSON.stringify(fresh);
    state = fresh;
    cacheState();
    $('#connection').textContent = '● Bağlı';
    $('#connection').classList.add('connected');
    if (changed || !$('#feed').children.length) render();
  } catch (error) {
    $('#connection').textContent = '● Bağlantı yok';
    if (state.items.length) return;
    $('#feedTitle').textContent = 'Haber akışına ulaşılamadı';
    $('#empty').textContent = 'Bu proje Netlify üzerinde çalışırken haberler yüklenir.';
    $('#empty').classList.remove('hidden');
  }
}

function setAdmin(enabled) {
  $('#adminPanel').classList.remove('hidden');
  $('#loginForm').classList.toggle('hidden',enabled);
  $('#editor').classList.toggle('hidden',!enabled);
  $('#logout').classList.toggle('hidden',!enabled);
  $('#adminToggle').textContent = enabled ? 'Yönetim açık' : 'Yönetici girişi';
  render();
}
function editItem(id) {
  const item = state.items.find((entry) => entry.id === id);
  if (!item) return;
  $('#itemId').value = item.id;
  $('#category').value = item.categoryId;
  $('#title').value = item.title || '';
  $('#link').value = item.link;
  $('#newsText').value = item.text || '';
  $('#formHeading').textContent = 'Haberi düzenle';
  $('#saveNews').textContent = 'Değişiklikleri kaydet';
  $('#cancelEdit').classList.remove('hidden');
  $('#newsForm').scrollIntoView({behavior:'smooth',block:'center'});
}
function clearForm() {
  $('#newsForm').reset(); $('#itemId').value = '';
  $('#formHeading').textContent = 'Yeni haber ekle'; $('#saveNews').textContent = 'Haberi ekle';
  $('#cancelEdit').classList.add('hidden');
}
async function syncRequest(method,payload,message) {
  try { state = await request(method,payload); cacheState(); setError(); render(); toast(message); return true; }
  catch (error) { setError(error.message); return false; }
}
async function deleteItem(id) {
  if (!confirm('Bu haberi ve devam haberlerini silmek istiyor musunuz?')) return;
  await syncRequest('DELETE',{id},'Haber silindi.');
}
async function addFollowup(event,form) {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(form));
  if (!validUrl(values.link)) return toast('Geçerli bir http veya https bağlantısı girin.');
  await syncRequest('POST',{resource:'followup',itemId:form.dataset.followForm,...values},'Devam haberi eklendi.');
}
async function deleteFollowup(value) {
  const [itemId,followupId] = value.split('|');
  if (!confirm('Bu devam haberini silmek istiyor musunuz?')) return;
  await syncRequest('DELETE',{resource:'followup',itemId,followupId},'Devam haberi silindi.');
}
async function editFollowup(value) {
  const [itemId,followupId] = value.split('|');
  const item = state.items.find((entry)=>entry.id===itemId), followup = item?.followups?.find((entry)=>entry.id===followupId);
  if (!followup) return;
  const title = prompt('Devam haberinin başlığı (isteğe bağlı)',followup.title || '');
  if (title === null) return;
  const link = prompt('Devam haberinin bağlantısı',followup.link);
  if (link === null) return;
  if (!validUrl(link)) return toast('Geçerli bir http veya https bağlantısı girin.');
  const text = prompt('Paylaşma hakkınız olan haber metni (isteğe bağlı)', followup.text || '');
  if (text === null) return;
  await syncRequest('PUT',{resource:'followup',itemId,followupId,title,link,text},'Devam haberi güncellendi.');
}

async function renameCategory(id) {
  const category = categories().find((entry) => entry.id === id);
  if (!category) return;
  const name = prompt('Kategori adı', category.name);
  if (name === null) return;
  if (!name.trim()) return toast('Kategori adı boş olamaz.');
  await syncRequest('PUT', {resource:'category', id, name:name.trim()}, 'Kategori güncellendi.');
}
async function deleteCategory(id) {
  const category = categories().find((entry) => entry.id === id);
  if (!category) return;
  if (categories().length <= 1) return toast('En az bir kategori kalmalı.');
  if (!confirm(`“${category.name}” kategorisini silmek istiyor musunuz? Bu kategorideki haberler “Kategorisiz” olarak kalır.`)) return;
  await syncRequest('DELETE', {resource:'category', id}, 'Kategori silindi.');
}

$('#adminToggle').onclick = () => { $('#adminPanel').classList.toggle('hidden'); if (!$('#adminPanel').classList.contains('hidden')) $('#adminKey').focus(); };
$('#loginForm').onsubmit = async (event) => {
  event.preventDefault(); adminKey = $('#adminKey').value.trim();
  try { await request('POST',{resource:'check'}); }
  catch (error) {
    if (error.message.includes('Yetkisiz')) { adminKey=''; return setError('Yönetici anahtarı doğrulanamadı.'); }
    adminKey=''; return setError(error.message);
  }
  setError(); setAdmin(true); $('#adminKey').value='';
};
$('#logout').onclick = () => { adminKey=''; setAdmin(false); };
$('#newsForm').onsubmit = async (event) => {
  event.preventDefault();
  const payload = {categoryId:$('#category').value,title:$('#title').value.trim(),link:$('#link').value.trim(),text:$('#newsText').value.trim()};
  if (!validUrl(payload.link)) return setError('Geçerli bir http veya https haber bağlantısı girin.');
  const id = $('#itemId').value;
  await syncRequest(id?'PUT':'POST',id?{...payload,id}:payload,id?'Haber güncellendi.':'Haber eklendi.');
  clearForm();
};
$('#cancelEdit').onclick = clearForm;
$('#categoryForm').onsubmit = async (event) => {
  event.preventDefault();
  const name = $('#newCategory').value.trim();
  if (!name) return;
  if (await syncRequest('POST', {resource:'category', name}, 'Kategori eklendi.')) $('#newCategory').value = '';
};
const cachedState = readCachedState();
if (cachedState) {
  state = cachedState;
  $('#connection').textContent = '● Güncelleniyor';
  render();
}
load();

let twitterWidgetsPromise;
let xPreviewObserver;
let orderSaving = false;
let navigationCleanup;
const xTextRequests = new Map();

function readCachedState() {
  try {
    const cached = JSON.parse(localStorage.getItem(FEED_CACHE_KEY));
    if (!Array.isArray(cached?.items)) return null;
    return {
      items:cached.items,
      categories:Array.isArray(cached.categories) && cached.categories.length ? cached.categories : DEFAULT_CATEGORIES,
    };
  } catch {
    return null;
  }
}

function cacheState() {
  try { localStorage.setItem(FEED_CACHE_KEY, JSON.stringify(state)); }
  catch { /* Private browsing or full storage: continue without a cache. */ }
}

async function request(method = 'GET', payload) {
  const headers = {};
  if (method !== 'GET') headers['content-type'] = 'application/json';
  if (method !== 'GET' && adminKey) headers['x-admin-key'] = adminKey;
  const response = await fetch('/.netlify/functions/news', { method, headers, cache:'no-store', ...(payload ? { body:JSON.stringify(payload) } : {}) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.message || `İstek tamamlanamadı (${response.status}).`);
  return result;
}

function validUrl(value) {
  try { const url = new URL(value); return ['http:','https:'].includes(url.protocol); } catch { return false; }
}
function isXPost(value) {
  try { const url = new URL(value); return ['x.com','www.x.com','twitter.com','www.twitter.com'].includes(url.hostname) && /\/status\/\d+/.test(url.pathname); } catch { return false; }
}
function displayTitle(item) { return item.title?.trim() || (isXPost(item.link) ? 'X gönderisi' : 'Başlıksız haber'); }
function setError(message = '') { const el = $('#errorMessage'); el.textContent = message; el.classList.toggle('hidden', !message); }
function toast(message) { const el = $('#toast'); el.textContent = message; el.classList.add('show'); clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.remove('show'), 2300); }
function categories() { return state.categories?.length ? state.categories : DEFAULT_CATEGORIES; }

function renderFilters() {
  const list = categories();
  if (activeCategory && !list.some((category) => category.id === activeCategory)) activeCategory = '';
  $('#filters').innerHTML = `<button class="filter ${!activeCategory?'active':''}" data-filter="">Hepsi</button>${list.map((category) => `<button class="filter ${activeCategory===category.id?'active':''}" data-filter="${esc(category.id)}">${esc(category.name)}</button>`).join('')}`;
  $('#filters').querySelectorAll('[data-filter]').forEach((button) => button.onclick = () => { activeCategory = button.dataset.filter; renderFilters(); renderFeed(); });
  const previousValue = $('#category').value;
  $('#category').innerHTML = list.map((category) => `<option value="${esc(category.id)}">${esc(category.name)}</option>`).join('');
  if (list.some((category) => category.id === previousValue)) $('#category').value = previousValue;
  else if (list.length) $('#category').value = list[0].id;
  if (adminKey) renderCategories();
}

function safeLink(url, label, className = 'story-link') {
  if (!validUrl(url)) return '';
  return `<a class="${className}" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label || url)} ↗</a>`;
}

function xPostId(value) {
  try { return new URL(value).pathname.match(/\/status\/(\d+)/)?.[1] || ''; }
  catch { return ''; }
}

function loadTwitterWidgets() {
  if (window.twttr?.widgets) return Promise.resolve(window.twttr);
  if (twitterWidgetsPromise) return twitterWidgetsPromise;

  twitterWidgetsPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://platform.x.com/widgets.js';
    script.onload = () => {
      const twitter = window.twttr;
      if (typeof twitter?.ready === 'function') {
        twitter.ready(() => twitter.widgets ? resolve(twitter) : reject(new Error('X gönderi aracı başlatılamadı.')));
      } else if (twitter?.widgets) {
        resolve(twitter);
      } else {
        reject(new Error('X gönderi aracı yüklenemedi.'));
      }
    };
    script.onerror = () => reject(new Error('X ön izlemesi yüklenemedi.'));
    document.head.append(script);
  }).catch((error) => {
    twitterWidgetsPromise = null;
    throw error;
  });

  return twitterWidgetsPromise;
}

function readerMarkup(text, link, isX = false) {
  return `<div class="inline-reader"><div class="reader-text is-collapsed">${esc(text)}</div><button type="button" class="reader-toggle" aria-expanded="false" hidden>Daha fazla göster</button><div class="reader-source">${safeLink(link, isX?'Orijinal gönderiyi aç':'Orijinal haberi aç')}</div></div>`;
}

function measureReaders(root) {
  requestAnimationFrame(() => {
    root.querySelectorAll('.inline-reader').forEach((reader) => {
      const text = reader.querySelector('.reader-text');
      const button = reader.querySelector('.reader-toggle');
      if (button.getAttribute('aria-expanded') === 'true') return;
      button.hidden = text.scrollHeight <= text.clientHeight + 1;
    });
  });
}

function extractXText(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const paragraph = doc.querySelector('blockquote p');
  if (!paragraph) return '';
  paragraph.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  return paragraph.textContent.trim();
}

async function loadXPreview(preview) {
  if (preview.dataset.xLoading || preview.dataset.xLoaded) return;
  const link = preview.dataset.xUrl;
  const id = xPostId(link || '');
  if (!id) return;
  preview.dataset.xLoading = 'true';
  try {
    if (!xTextRequests.has(id)) {
      const pending = fetch(`/.netlify/functions/news?x=${encodeURIComponent(id)}`)
        .then((response) => { if (!response.ok) throw new Error('X metni alınamadı.'); return response.json(); })
        .then((data) => ({ text:typeof data.text === 'string' ? data.text : extractXText(data.html || ''), author:data.author || '' }))
        .catch((error) => { xTextRequests.delete(id); throw error; });
      xTextRequests.set(id, pending);
    }
    const { text, author } = await xTextRequests.get(id);
    if (!text) throw new Error('X metni bulunamadı.');
    preview.innerHTML = `${author?`<div class="reader-author">${esc(author)}</div>`:''}${readerMarkup(text, link, true)}<button type="button" class="reader-media" data-show-embed>Gönderi görselini göster</button><div class="embed-slot"></div>`;
    measureReaders(preview);
    preview.dataset.xLoaded = 'true';
  } catch {
    preview.classList.add('x-embed-failed');
    preview.innerHTML = safeLink(link, 'Orijinal gönderiyi aç', 'x-fallback-link');
  } finally {
    delete preview.dataset.xLoading;
  }
}

function bindReaders(root) {
  measureReaders(root);
  root.onclick = async (event) => {
    const toggle = event.target.closest('.reader-toggle');
    if (toggle) {
      const text = toggle.closest('.inline-reader').querySelector('.reader-text');
      const expanded = toggle.getAttribute('aria-expanded') !== 'true';
      text.classList.toggle('is-collapsed', !expanded);
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.textContent = expanded ? 'Daha az göster' : 'Daha fazla göster';
      return;
    }
    const button = event.target.closest('[data-show-embed]');
    if (!button) return;
    const preview = button.closest('[data-x-preview]');
    const slot = preview.querySelector('.embed-slot');
    if (slot.childElementCount) { slot.replaceChildren(); button.textContent = 'Gönderi görselini göster'; return; }
    button.disabled = true;
    try {
      const twitter = await loadTwitterWidgets();
      const post = await twitter.widgets.createTweet(xPostId(preview.dataset.xUrl), slot, {theme:'dark', dnt:true, lang:'tr', conversation:'none'});
      if (!post) throw new Error('Görsel yüklenemedi.');
      button.textContent = 'Görseli gizle';
    } catch { slot.replaceChildren(); toast('X görseli yüklenemedi.'); }
    finally { button.disabled = false; }
  };
}

window.addEventListener('resize', () => measureReaders($('#feed')), { passive:true });

function observeXPreviews(root) {
  const previews = root.querySelectorAll('[data-x-preview]:not([data-x-loading]):not([data-x-loaded])');
  if (!previews.length) return;

  if (!('IntersectionObserver' in window)) {
    previews.forEach(loadXPreview);
    return;
  }

  xPreviewObserver ??= new IntersectionObserver((entries, observer) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      observer.unobserve(entry.target);
      loadXPreview(entry.target);
    });
  }, { rootMargin:'240px 0px' });
  previews.forEach((preview) => xPreviewObserver.observe(preview));
}

function renderFollowups(item, canManage) {
  const list = Array.isArray(item.followups) ? item.followups : [];
  const entries = list.map((entry) => `<div class="follow"><h4>${esc(displayTitle(entry))}</h4>${entry.text?.trim()?readerMarkup(entry.text, entry.link, isXPost(entry.link)):isXPost(entry.link)?`<div class="post-preview follow-preview" data-x-preview data-x-url="${esc(entry.link)}"><a href="${esc(entry.link)}" target="_blank" rel="noopener noreferrer">Orijinal gönderiyi aç</a></div>`:`<div class="follow-preview-text">${safeLink(entry.link,'Orijinal haberi aç','follow-link')}</div>`}${canManage?`<div class="follow-edit"><button class="mini" data-edit-follow="${esc(item.id)}|${esc(entry.id)}">Düzenle</button><button class="mini danger" data-delete-follow="${esc(item.id)}|${esc(entry.id)}">Sil</button></div>`:''}</div>`).join('');
  return `${list.length?`<div class="followups"><div class="follow-title">HABERİN DEVAMI · ${list.length}</div>${entries}</div>`:''}${canManage?`<div class="follow-admin"><div class="follow-title">BU HABERLE İLGİLİ DEVAM HABERİ EKLE</div><form class="follow-form" data-follow-form="${esc(item.id)}"><input name="title" maxlength="240" placeholder="Başlık (isteğe bağlı)"><input name="link" type="url" placeholder="https://kaynak.com/devam-haberi" required><textarea name="text" rows="3" placeholder="Paylaşma hakkınız olan haber metni (isteğe bağlı)"></textarea><button>Devam haberi ekle</button></form></div>`:''}`;
}

function renderAdminItems() {
  const items = state.items;
  $('#adminCount').textContent = `${items.length} haber`;
  $('#adminList')?.remove();
  if (!items.length) return;
  const list = document.createElement('div');
  list.id = 'adminList';
  list.innerHTML = items.map((item, index) => `<div class="admin-story"><div><b>${esc(displayTitle(item))}</b><small>${esc(categories().find((c)=>c.id===item.categoryId)?.name || 'Kategorisiz')}</small></div><div class="admin-story-actions"><button class="mini" data-move-item="${esc(item.id)}" data-direction="up" ${index === 0 || orderSaving ? 'disabled' : ''}>↑ Yukarı</button><button class="mini" data-move-item="${esc(item.id)}" data-direction="down" ${index === items.length - 1 || orderSaving ? 'disabled' : ''}>↓ Aşağı</button><button class="mini" data-edit-item="${esc(item.id)}">Düzenle</button><button class="mini danger" data-delete-item="${esc(item.id)}">Sil</button></div></div>`).join('');
  $('#editor').append(list);
  list.querySelectorAll('[data-edit-item]').forEach((button) => button.onclick = () => editItem(button.dataset.editItem));
  list.querySelectorAll('[data-delete-item]').forEach((button) => button.onclick = () => deleteItem(button.dataset.deleteItem));
  list.querySelectorAll('[data-move-item]').forEach((button) => button.onclick = () => moveItem(button.dataset.moveItem, button.dataset.direction));
}

async function moveItem(id, direction) {
  if (orderSaving) return;
  const from = state.items.findIndex((item) => item.id === id);
  const to = from + (direction === 'up' ? -1 : 1);
  if (from < 0 || to < 0 || to >= state.items.length) return;
  const previous = state.items.slice();
  [state.items[from], state.items[to]] = [state.items[to], state.items[from]];
  orderSaving = true;
  render();
  let needsRender = true;
  try {
    const saved = await request('PUT', {resource:'order', id, direction});
    needsRender = JSON.stringify(state) !== JSON.stringify(saved);
    state = saved;
    cacheState();
    setError();
    toast('Haber sırası kaydedildi.');
  } catch (error) {
    state.items = previous;
    setError(error.message);
  } finally {
    orderSaving = false;
    if (needsRender) render();
    else renderAdminItems();
    const buttons = [...(document.querySelectorAll('#adminList [data-move-item]'))];
    const next = buttons.find((button) => button.dataset.moveItem === id && button.dataset.direction === direction && !button.disabled)
      || buttons.find((button) => button.dataset.moveItem === id && !button.disabled);
    next?.focus({preventScroll:true});
  }
}

function renderCategories() {
  const container = $('#categoryList');
  if (!container) return;
  container.innerHTML = categories().map((category) => `<div class="category-row"><span>${esc(category.name)}</span><div><button class="mini" data-rename-category="${esc(category.id)}">Düzenle</button><button class="mini danger" data-delete-category="${esc(category.id)}">Sil</button></div></div>`).join('');
  container.querySelectorAll('[data-rename-category]').forEach((button) => button.onclick = () => renameCategory(button.dataset.renameCategory));
  container.querySelectorAll('[data-delete-category]').forEach((button) => button.onclick = () => deleteCategory(button.dataset.deleteCategory));
}

function renderFeed() {
  const items = state.items.filter((item) => !activeCategory || item.categoryId===activeCategory);
  $('#feedTitle').textContent = 'Son haberler';
  $('#empty').classList.toggle('hidden', items.length > 0);
  renderStoryIndex(items);
  $('#feed').innerHTML = items.map((item) => {
    const category = categories().find((entry) => entry.id === item.categoryId)?.name || 'Kategorisiz';
    const canManage = Boolean(adminKey);
    const preview = item.text?.trim() ? readerMarkup(item.text, item.link, isXPost(item.link)) : isXPost(item.link)
      ? `<div class="post-preview" data-x-preview data-x-url="${esc(item.link)}"><a href="${esc(item.link)}" target="_blank" rel="noopener noreferrer">Orijinal gönderiyi aç</a></div>`
      : safeLink(item.link, 'Haberi aç ↗');
    return `<article id="story-${esc(item.id)}" class="story" tabindex="-1"><div class="story-meta"><span class="tag">${esc(category)}</span></div>${canManage?`<div class="story-actions"><button class="mini" data-edit-item="${esc(item.id)}">Düzenle</button><button class="mini danger" data-delete-item="${esc(item.id)}">Sil</button></div>`:''}<h3 class="story-title">${esc(displayTitle(item))}</h3><div class="story-preview">${preview}</div>${renderFollowups(item,canManage)}</article>`;
  }).join('');
  $('#feed').querySelectorAll('[data-edit-item]').forEach((button) => button.onclick = () => editItem(button.dataset.editItem));
  $('#feed').querySelectorAll('[data-delete-item]').forEach((button) => button.onclick = () => deleteItem(button.dataset.deleteItem));
  $('#feed').querySelectorAll('[data-follow-form]').forEach((form) => form.onsubmit = (event) => addFollowup(event,form));
  $('#feed').querySelectorAll('[data-delete-follow]').forEach((button) => button.onclick = () => deleteFollowup(button.dataset.deleteFollow));
  $('#feed').querySelectorAll('[data-edit-follow]').forEach((button) => button.onclick = () => editFollowup(button.dataset.editFollow));
  bindReaders($('#feed'));
  observeXPreviews($('#feed'));
  $('#storyIndexList').querySelectorAll('[data-story-target]').forEach((link) => link.onclick = (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const target = document.getElementById(`story-${link.dataset.storyTarget}`);
    if (!target) return;
    navigateToStory(target);
  });
}

function navigateToStory(target) {
  navigationCleanup?.();
  let observer, timer, frame;
  const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
  const cleanup = () => {
    observer?.disconnect();
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    events.forEach((event) => window.removeEventListener(event, cleanup));
    document.documentElement.classList.remove('aligning-story');
    if (navigationCleanup === cleanup) navigationCleanup = null;
  };
  const align = () => {
    if (!target.isConnected) return cleanup();
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => target.scrollIntoView({behavior:'instant', block:'start'}));
  };
  navigationCleanup = cleanup;
  document.documentElement.classList.add('aligning-story');
  target.focus({preventScroll:true});
  history.replaceState(null, '', `#${target.id}`);
  // X previews reserve their space before loading; correct other layout changes briefly.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (navigationCleanup !== cleanup) return;
    align();
    if ('ResizeObserver' in window) {
      observer = new ResizeObserver(align);
      observer.observe($('#feed'));
      observer.observe($('#storyIndex'));
    }
    events.forEach((event) => window.addEventListener(event, cleanup, {passive:true}));
    timer = setTimeout(cleanup, 1500);
  }));
}

function renderStoryIndex(items) {
  const section = $('#storyIndex');
  const list = $('#storyIndexList');
  section.classList.toggle('hidden', items.length === 0);
  $('#storyIndexCount').textContent = `${items.length} haber`;
  list.innerHTML = items.map((item) => {
    const category = categories().find((entry) => entry.id === item.categoryId)?.name || 'Kategorisiz';
    return `<li><div class="story-index-row"><div><a class="story-index-title" href="#story-${esc(item.id)}" data-story-target="${esc(item.id)}">${esc(displayTitle(item))}</a><span class="story-index-category">${esc(category)}</span></div><a class="story-index-go" href="#story-${esc(item.id)}" data-story-target="${esc(item.id)}">Git</a></div></li>`;
  }).join('');
}

function render() { renderFilters(); renderFeed(); if (adminKey) renderAdminItems(); }
async function load() {
  try {
    const incoming = await request();
    const fresh = { items:Array.isArray(incoming.items)?incoming.items:[], categories:Array.isArray(incoming.categories)&&incoming.categories.length?incoming.categories:DEFAULT_CATEGORIES };
    const changed = JSON.stringify(state) !== JSON.stringify(fresh);
    state = fresh;
    cacheState();
    $('#connection').textContent = '● Bağlı';
    $('#connection').classList.add('connected');
    if (changed || !$('#feed').children.length) render();
  } catch (error) {
    $('#connection').textContent = '● Bağlantı yok';
    if (state.items.length) return;
    $('#feedTitle').textContent = 'Haber akışına ulaşılamadı';
    $('#empty').textContent = 'Bu proje Netlify üzerinde çalışırken haberler yüklenir.';
    $('#empty').classList.remove('hidden');
  }
}

function setAdmin(enabled) {
  $('#adminPanel').classList.remove('hidden');
  $('#loginForm').classList.toggle('hidden',enabled);
  $('#editor').classList.toggle('hidden',!enabled);
  $('#logout').classList.toggle('hidden',!enabled);
  $('#adminToggle').textContent = enabled ? 'Yönetim açık' : 'Yönetici girişi';
  render();
}
function editItem(id) {
  const item = state.items.find((entry) => entry.id === id);
  if (!item) return;
  $('#itemId').value = item.id;
  $('#category').value = item.categoryId;
  $('#title').value = item.title || '';
  $('#link').value = item.link;
  $('#newsText').value = item.text || '';
  $('#formHeading').textContent = 'Haberi düzenle';
  $('#saveNews').textContent = 'Değişiklikleri kaydet';
  $('#cancelEdit').classList.remove('hidden');
  $('#newsForm').scrollIntoView({behavior:'smooth',block:'center'});
}
function clearForm() {
  $('#newsForm').reset(); $('#itemId').value = '';
  $('#formHeading').textContent = 'Yeni haber ekle'; $('#saveNews').textContent = 'Haberi ekle';
  $('#cancelEdit').classList.add('hidden');
}
async function syncRequest(method,payload,message) {
  try { state = await request(method,payload); cacheState(); setError(); render(); toast(message); return true; }
  catch (error) { setError(error.message); return false; }
}
async function deleteItem(id) {
  if (!confirm('Bu haberi ve devam haberlerini silmek istiyor musunuz?')) return;
  await syncRequest('DELETE',{id},'Haber silindi.');
}
async function addFollowup(event,form) {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(form));
  if (!validUrl(values.link)) return toast('Geçerli bir http veya https bağlantısı girin.');
  await syncRequest('POST',{resource:'followup',itemId:form.dataset.followForm,...values},'Devam haberi eklendi.');
}
async function deleteFollowup(value) {
  const [itemId,followupId] = value.split('|');
  if (!confirm('Bu devam haberini silmek istiyor musunuz?')) return;
  await syncRequest('DELETE',{resource:'followup',itemId,followupId},'Devam haberi silindi.');
}
async function editFollowup(value) {
  const [itemId,followupId] = value.split('|');
  const item = state.items.find((entry)=>entry.id===itemId), followup = item?.followups?.find((entry)=>entry.id===followupId);
  if (!followup) return;
  const title = prompt('Devam haberinin başlığı (isteğe bağlı)',followup.title || '');
  if (title === null) return;
  const link = prompt('Devam haberinin bağlantısı',followup.link);
  if (link === null) return;
  if (!validUrl(link)) return toast('Geçerli bir http veya https bağlantısı girin.');
  const text = prompt('Paylaşma hakkınız olan haber metni (isteğe bağlı)', followup.text || '');
  if (text === null) return;
  await syncRequest('PUT',{resource:'followup',itemId,followupId,title,link,text},'Devam haberi güncellendi.');
}

async function renameCategory(id) {
  const category = categories().find((entry) => entry.id === id);
  if (!category) return;
  const name = prompt('Kategori adı', category.name);
  if (name === null) return;
  if (!name.trim()) return toast('Kategori adı boş olamaz.');
  await syncRequest('PUT', {resource:'category', id, name:name.trim()}, 'Kategori güncellendi.');
}
async function deleteCategory(id) {
  const category = categories().find((entry) => entry.id === id);
  if (!category) return;
  if (categories().length <= 1) return toast('En az bir kategori kalmalı.');
  if (!confirm(`“${category.name}” kategorisini silmek istiyor musunuz? Bu kategorideki haberler “Kategorisiz” olarak kalır.`)) return;
  await syncRequest('DELETE', {resource:'category', id}, 'Kategori silindi.');
}

$('#adminToggle').onclick = () => { $('#adminPanel').classList.toggle('hidden'); if (!$('#adminPanel').classList.contains('hidden')) $('#adminKey').focus(); };
$('#loginForm').onsubmit = async (event) => {
  event.preventDefault(); adminKey = $('#adminKey').value.trim();
  try { await request('POST',{resource:'check'}); }
  catch (error) {
    if (error.message.includes('Yetkisiz')) { adminKey=''; return setError('Yönetici anahtarı doğrulanamadı.'); }
    adminKey=''; return setError(error.message);
  }
  setError(); setAdmin(true); $('#adminKey').value='';
};
$('#logout').onclick = () => { adminKey=''; setAdmin(false); };
$('#newsForm').onsubmit = async (event) => {
  event.preventDefault();
  const payload = {categoryId:$('#category').value,title:$('#title').value.trim(),link:$('#link').value.trim(),text:$('#newsText').value.trim()};
  if (!validUrl(payload.link)) return setError('Geçerli bir http veya https haber bağlantısı girin.');
  const id = $('#itemId').value;
  await syncRequest(id?'PUT':'POST',id?{...payload,id}:payload,id?'Haber güncellendi.':'Haber eklendi.');
  clearForm();
};
$('#cancelEdit').onclick = clearForm;
$('#categoryForm').onsubmit = async (event) => {
  event.preventDefault();
  const name = $('#newCategory').value.trim();
  if (!name) return;
  if (await syncRequest('POST', {resource:'category', name}, 'Kategori eklendi.')) $('#newCategory').value = '';
};
const cachedState = readCachedState();
if (cachedState) {
  state = cachedState;
  $('#connection').textContent = '● Güncelleniyor';
  render();
}
load();
