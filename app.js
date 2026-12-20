import * as pdfjsLib from './vendor/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', import.meta.url).href;
const PDF_OPTS = {
  cMapUrl: new URL('./vendor/cmaps/', import.meta.url).href,
  cMapPacked: true,
  standardFontDataUrl: new URL('./vendor/standard_fonts/', import.meta.url).href,
  wasmUrl: new URL('./vendor/wasm/', import.meta.url).href,
};

const $ = (id) => document.getElementById(id);
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const ZOOMS = [1, 1.25, 1.5, 2, 2.5, 3];

/* =====================  KHO DỮ LIỆU (IndexedDB)  ===================== */
// books: thông tin sách + trang đang đọc; files: nội dung PDF; marks: bôi vàng / ghi chú
let db;
function openDB() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('docsach', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('books', { keyPath: 'id' });
      d.createObjectStore('files', { keyPath: 'id' });
      d.createObjectStore('marks', { keyPath: 'id' }).createIndex('bookId', 'bookId');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
function tx(stores, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let result;
    const s = Array.isArray(stores) ? stores.map((n) => t.objectStore(n)) : [t.objectStore(stores)];
    const req = fn(...s);
    if (req) req.onsuccess = () => { result = req.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Giao dịch bị huỷ'));
  });
}
const getAll = (store) => tx(store, 'readonly', (s) => s.getAll());
const get = (store, key) => tx(store, 'readonly', (s) => s.get(key));
const put = (store, val) => tx(store, 'readwrite', (s) => s.put(val));
const del = (store, key) => tx(store, 'readwrite', (s) => s.delete(key));
const marksOf = (bookId) => tx('marks', 'readonly', (s) => s.index('bookId').getAll(bookId));

/* =====================  TIỆN ÍCH  ===================== */
let toastTimer;
function toast(msg, ms = 2500) {
  const t = $('importStatus');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => (t.hidden = true), ms);
}
function show(screen) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === screen));
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* =====================  TỦ SÁCH  ===================== */
async function renderLibrary() {
  const books = (await getAll('books')).sort((a, b) => (b.lastOpened || b.addedAt) - (a.lastOpened || a.addedAt));
  const list = $('bookList');
  list.innerHTML = '';
  $('emptyState').hidden = books.length > 0;
  for (const b of books) {
    const pct = b.numPages ? Math.round(((b.lastPage || 1) / b.numPages) * 100) : 0;
    const el = document.createElement('div');
    el.className = 'book';
    el.innerHTML = `
      ${b.thumb ? `<img src="${b.thumb}" alt="">` : '<div class="noimg"></div>'}
      <div class="meta">
        <div class="name">${esc(b.title)}</div>
        <div class="prog-text">Trang ${b.lastPage || 1} / ${b.numPages}</div>
        <div class="bar"><i style="width:${pct}%"></i></div>
      </div>
      <button class="del" aria-label="Xoá sách">✕</button>`;
    el.addEventListener('click', () => openBook(b.id));
    el.querySelector('.del').addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!confirm(`Xoá sách "${b.title}" cùng toàn bộ ghi chú?`)) return;
      const marks = await marksOf(b.id);
      await tx(['books', 'files', 'marks'], 'readwrite', (bs, fs, ms) => {
        bs.delete(b.id);
        fs.delete(b.id);
        marks.forEach((m) => ms.delete(m.id));
      });
      renderLibrary();
    });
    list.appendChild(el);
  }
}

async function makeThumb(pdf) {
  try {
    const page = await pdf.getPage(1);
    const v1 = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: 300 / v1.width });
    const c = document.createElement('canvas');
    c.width = Math.floor(viewport.width);
    c.height = Math.floor(viewport.height);
    await page.render({ canvas: c, canvasContext: c.getContext('2d'), viewport }).promise;
    return c.toDataURL('image/jpeg', 0.75);
  } catch {
    return null;
  }
}

$('fileInput').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  let ok = 0;
  for (const [i, f] of files.entries()) {
    toast(`Đang thêm ${i + 1}/${files.length}: ${f.name}`, 0);
    try {
      const buf = await f.arrayBuffer();
      const task = pdfjsLib.getDocument({ ...PDF_OPTS, data: new Uint8Array(buf.slice(0)) });
      const pdf = await task.promise;
      const id = uid();
      const book = {
        id,
        title: f.name.replace(/\.pdf$/i, ''),
        numPages: pdf.numPages,
        lastPage: 1,
        zoom: 1,
        addedAt: Date.now(),
        lastOpened: 0,
        size: f.size,
        thumb: await makeThumb(pdf),
      };
      task.destroy();
      await tx(['books', 'files'], 'readwrite', (bs, fs) => {
        bs.put(book);
        fs.put({ id, data: buf });
      });
      ok++;
    } catch (err) {
      console.error(err);
      toast(`Không mở được "${f.name}": ${err.message || err}`, 5000);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  if (ok) toast(ok === 1 ? 'Đã thêm sách' : `Đã thêm ${ok} sách`);
  renderLibrary();
});

/* =====================  ĐỌC SÁCH  ===================== */
const R = {
  book: null,
  pdf: null,
  page: 1,
  zoom: 1,
  marks: [],
  renderToken: 0,
  textLayer: null,
  sel: null, // vùng chữ đang chọn: {rects, text}
};

async function openBook(id) {
  const [book, file] = await Promise.all([get('books', id), get('files', id)]);
  if (!book || !file) return toast('Không tìm thấy sách');
  toast('Đang mở…', 0);
  try {
    R.task?.destroy();
    R.task = pdfjsLib.getDocument({ ...PDF_OPTS, data: new Uint8Array(file.data.slice(0)) });
    R.pdf = await R.task.promise;
  } catch (err) {
    return toast('Không mở được sách: ' + (err.message || err), 5000);
  }
  $('importStatus').hidden = true;
  clearPageCache();
  R.book = book;
  R.zoom = book.zoom || 1;
  R.marks = await marksOf(id);
  $('bookTitle').textContent = book.title;
  show('reader');
  history.pushState({ reader: true }, '');
  await goTo(Math.min(Math.max(book.lastPage || 1, 1), R.pdf.numPages));
}

function closeBook() {
  turning?.cleanup();
  R.textLayer?.cancel();
  clearPageCache();
  R.task?.destroy();
  R.task = null;
  R.pdf = null;
  R.book = null;
  hideSelBar();
  $('reader').classList.remove('immersive');
  show('library');
  renderLibrary();
}
$('backBtn').addEventListener('click', () => history.back());
window.addEventListener('popstate', () => {
  if (R.book) closeBook();
});

async function saveProgress() {
  if (!R.book) return;
  R.book.lastPage = R.page;
  R.book.zoom = R.zoom;
  R.book.lastOpened = Date.now();
  await put('books', R.book);
}

async function goTo(n, { keepScroll = false } = {}) {
  if (!R.pdf) return;
  n = Math.min(Math.max(1, n), R.pdf.numPages);
  R.page = n;
  $('pageInfo').textContent = `${n} / ${R.pdf.numPages}`;
  $('prevBtn').disabled = n <= 1;
  $('nextBtn').disabled = n >= R.pdf.numPages;
  hideSelBar();
  saveProgress(); // lưu ngay để thoát app vẫn nhớ trang
  await renderPage(keepScroll);
}

/* ---------- vẽ trang (có bộ nhớ đệm để lật trang tức thì) ---------- */
const pageCache = new Map(); // khoá "trang|tỉ lệ|dpr" -> Promise<{canvas, viewport, page, scale}>
const CACHE_MAX = 6;

function fitScale(page) {
  const v = $('viewer');
  const availW = v.clientWidth - 26; // chừa chỗ cho mép giấy và bóng
  const availH = v.clientHeight - 24;
  const base = page.getViewport({ scale: 1 });
  // vừa khít chiều rộng; trên màn ngang/máy tính thì vừa cả chiều cao
  let fit = availW / base.width;
  if (v.clientWidth > v.clientHeight) fit = Math.min(fit, availH / base.height);
  return fit * R.zoom;
}

async function renderToCanvas(page, scale) {
  const viewport = page.getViewport({ scale });
  // canvas sắc nét theo mật độ điểm ảnh, giới hạn để iPhone không hết bộ nhớ
  const canvas = document.createElement('canvas');
  let dpr = window.devicePixelRatio || 1;
  const maxPixels = 12e6;
  if (viewport.width * viewport.height * dpr * dpr > maxPixels) dpr = Math.sqrt(maxPixels / (viewport.width * viewport.height));
  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  await page.render({
    canvas,
    canvasContext: canvas.getContext('2d'),
    viewport,
    transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
  }).promise;
  return { canvas, viewport, page, scale };
}

async function getRendered(n) {
  const pdf = R.pdf;
  const page = await pdf.getPage(n);
  const scale = fitScale(page);
  const key = `${n}|${scale.toFixed(4)}|${window.devicePixelRatio || 1}`;
  let p = pageCache.get(key);
  if (p) {
    pageCache.delete(key); // đưa lên cuối (mới dùng)
  } else {
    p = renderToCanvas(page, scale);
    p.catch(() => pageCache.delete(key));
  }
  pageCache.set(key, p);
  while (pageCache.size > CACHE_MAX) pageCache.delete(pageCache.keys().next().value);
  return p;
}

function clearPageCache() {
  for (const p of pageCache.values()) {
    p.then((r) => { if (!r.canvas.isConnected) { r.canvas.width = 0; r.canvas.height = 0; } }).catch(() => {});
  }
  pageCache.clear();
}

function prefetch() {
  if (!R.pdf || R.zoom > 1.5) return;
  const pdf = R.pdf;
  const go = () => {
    if (R.pdf !== pdf) return;
    for (const n of [R.page + 1, R.page - 1]) if (n >= 1 && n <= pdf.numPages) getRendered(n).catch(() => {});
  };
  (window.requestIdleCallback || ((f) => setTimeout(f, 150)))(go);
}

// mép giấy xếp chồng bên phải/dưới, dày mỏng theo số trang còn lại
function pageEdges() {
  const left = R.pdf ? (R.pdf.numPages - R.page) / Math.max(1, R.pdf.numPages - 1) : 0;
  const n = Math.round(1 + left * 5);
  const layers = [];
  for (let i = 1; i <= n; i++) {
    layers.push(`${i}px ${i * 0.6}px 0 0 ${i % 2 ? '#e6dcc6' : '#f8f2e4'}`);
  }
  layers.push(`${n + 1}px ${(n + 1) * 0.6}px 0 0 rgba(120,100,70,.35)`);
  layers.push('0 10px 28px rgba(0,0,0,.45)', '0 2px 6px rgba(0,0,0,.3)');
  return layers.join(',');
}

async function renderPage(keepScroll) {
  const token = ++R.renderToken;
  R.textLayer?.cancel();

  let r;
  try {
    r = await getRendered(R.page);
  } catch (err) {
    if (err?.name === 'RenderingCancelledException') return;
    throw err;
  }
  if (token !== R.renderToken) return;
  const { canvas, viewport, page, scale } = r;

  const w = `${Math.floor(viewport.width)}px`, h = `${Math.floor(viewport.height)}px`;
  const pageEl = $('page');
  Object.assign($('stage').style, { width: w, height: h });
  Object.assign(pageEl.style, { width: w, height: h, boxShadow: pageEdges() });
  pageEl.style.setProperty('--scale-factor', scale);
  pageEl.style.setProperty('--total-scale-factor', scale);
  const old = pageEl.querySelector(':scope > canvas');
  if (old !== canvas) old.replaceWith(canvas);

  // lớp chữ để chọn câu
  const tlEl = $('textLayer');
  tlEl.replaceChildren();
  drawMarks();
  if (!keepScroll) $('viewer').scrollTo(0, 0);
  R.textLayer = new pdfjsLib.TextLayer({
    textContentSource: page.streamTextContent({ includeMarkedContent: true, disableNormalization: true }),
    container: tlEl,
    viewport,
  });
  try {
    await R.textLayer.render();
  } catch {
    return;
  }
  if (token !== R.renderToken) return;
  const end = document.createElement('div');
  end.className = 'endOfContent';
  tlEl.appendChild(end);
  prefetch();
}

function buildMarks(layer, pageNum) {
  layer.replaceChildren();
  for (const m of R.marks.filter((m) => m.page === pageNum)) {
    m.rects.forEach((r, i) => {
      const d = document.createElement('div');
      d.className = 'mark' + (m.note ? ' has-note' : '');
      d.dataset.id = m.id;
      Object.assign(d.style, { left: r.x * 100 + '%', top: r.y * 100 + '%', width: r.w * 100 + '%', height: r.h * 100 + '%' });
      layer.appendChild(d);
      if (m.note && i === m.rects.length - 1) {
        const pin = document.createElement('div');
        pin.className = 'note-pin';
        pin.textContent = '✎';
        Object.assign(pin.style, { left: (r.x + r.w) * 100 + '%', top: r.y * 100 + '%' });
        layer.appendChild(pin);
      }
    });
  }
  return layer;
}
const drawMarks = () => buildMarks($('marks'), R.page);

function flashMark(id) {
  document.querySelectorAll(`#marks .mark[data-id="${id}"]`).forEach((d) => {
    d.classList.add('flash');
    d.scrollIntoView({ block: 'center' });
  });
}

/* ---------- lật trang như sách thật ---------- */
// Tờ giấy (leaf) xoay quanh gáy sách bên trái. p = 0: nằm phẳng trên trang, p = 1: đã lật hẳn sang trái.
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
let turning = null;

function copyCanvas(src) {
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
}
function paperSheet(cls) {
  const d = document.createElement('div');
  d.className = cls + ' paper';
  return d;
}
// lấp nội dung trang n (ảnh + vết bôi vàng) vào một tờ giấy khi vẽ xong
function fillSheet(sheet, n, withBack) {
  return getRendered(n).then((r) => {
    if (!sheet.isConnected && !turning) return;
    sheet.prepend(copyCanvas(r.canvas));
    sheet.append(buildMarks(Object.assign(document.createElement('div'), { className: 'marks-layer' }), n));
    if (withBack) withBack.prepend(copyCanvas(r.canvas));
  });
}

function beginTurn(dir) {
  if (turning || !R.pdf) return null;
  const target = R.page + dir;
  if (target < 1 || target > R.pdf.numPages) return null;
  hideSelBar();
  getSelection()?.removeAllRanges();

  const stage = $('stage');
  const leaf = document.createElement('div');
  leaf.className = 'leaf';
  const front = paperSheet('face front');
  const back = paperSheet('face back');
  const showThrough = document.createElement('div'); // chữ mặt trước hằn mờ qua mặt sau tờ giấy
  showThrough.className = 'show-through';
  back.append(showThrough);
  front.append(Object.assign(document.createElement('div'), { className: 'shade' }));
  back.append(Object.assign(document.createElement('div'), { className: 'shade' }));
  leaf.append(front, back);
  const cast = document.createElement('div'); // bóng tờ giấy đổ xuống trang bên dưới
  cast.className = 'cast';

  let under = null;
  let ready;
  if (dir > 0) {
    // tờ đang đọc lật đi, lộ ra trang sau ở bên dưới
    front.prepend(copyCanvas($('page').querySelector(':scope > canvas')));
    front.append($('marks').cloneNode(true));
    showThrough.append(copyCanvas($('page').querySelector(':scope > canvas')));
    under = paperSheet('under');
    under.append(cast);
    ready = fillSheet(under, target);
    stage.append(under, leaf);
  } else {
    // trang trước lật ngược về, phủ lên trang đang đọc
    ready = fillSheet(front, target, showThrough);
    $('page').append(cast);
    stage.append(leaf);
  }
  $('viewer').classList.add('turning');

  const t = {
    dir, target, leaf, under, cast, ready,
    p: dir > 0 ? 0 : 1,
    set(p) {
      t.p = p = Math.min(1, Math.max(0, p));
      const deg = -180 * p;
      // hơi nâng tờ giấy lên khi đang lật cho có chiều sâu
      leaf.style.transform = `rotateY(${deg}deg) translateZ(${Math.sin(Math.PI * p) * 2}px)`;
      const lift = Math.sin(Math.PI * p);
      front.querySelector('.shade').style.opacity = Math.min(1, p * 2.2);
      back.querySelector('.shade').style.opacity = 1 - Math.max(0, p - 0.5) * 1.6;
      const W = stage.clientWidth;
      const edge = Math.max(0, Math.cos(Math.PI * p)) * W; // mép tờ giấy chiếu xuống trang
      cast.style.left = `${edge}px`;
      cast.style.width = `${W * (0.08 + 0.3 * lift)}px`;
      cast.style.opacity = lift;
    },
    finish(complete) {
      const to = complete === (dir > 0) ? 1 : 0;
      const from = t.p;
      const dur = reduceMotion.matches ? 0 : 140 + 520 * Math.abs(to - from);
      const t0 = performance.now();
      const ease = (x) => 1 - Math.pow(1 - x, 3);
      return new Promise((resolve) => {
        const step = async (now) => {
          const k = dur ? Math.min(1, (now - t0) / dur) : 1;
          t.set(from + (to - from) * ease(k));
          if (k < 1) return requestAnimationFrame(step);
          if (complete) {
            await t.ready.catch(() => {});
            await goTo(target);
          }
          t.cleanup();
          resolve(complete);
        };
        requestAnimationFrame(step);
      });
    },
    cleanup() {
      leaf.remove();
      under?.remove();
      cast.remove();
      $('viewer').classList.remove('turning');
      turning = null;
    },
  };
  t.set(t.p);
  turning = t;
  return t;
}

async function turnPage(dir) {
  if (turning) return;
  if (reduceMotion.matches || $('viewer').scrollWidth > $('viewer').clientWidth + 2) return goTo(R.page + dir);
  const t = beginTurn(dir);
  if (!t) return;
  await t.ready.catch(() => {});
  return t.finish(true);
}

$('prevBtn').addEventListener('click', () => turnPage(-1));
$('nextBtn').addEventListener('click', () => turnPage(1));
document.addEventListener('keydown', (e) => {
  if (!R.book || e.target.closest('input, textarea') || !$('noteDialog').hidden) return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') { e.preventDefault(); turnPage(1); }
  if (e.key === 'ArrowLeft' || e.key === 'PageUp') turnPage(-1);
});

function setZoom(z) {
  R.zoom = z;
  saveProgress();
  renderPage(true);
}
$('zoomInBtn').addEventListener('click', () => setZoom(ZOOMS.find((z) => z > R.zoom) ?? R.zoom));
$('zoomOutBtn').addEventListener('click', () => setZoom([...ZOOMS].reverse().find((z) => z < R.zoom) ?? R.zoom));

// vẽ lại khi khung đọc đổi cỡ (xoay máy, ẩn/hiện thanh công cụ)
let resizeTimer, lastSize = '';
new ResizeObserver(() => {
  const v = $('viewer');
  const size = `${v.clientWidth}x${v.clientHeight}`;
  if (size === lastSize) return;
  lastSize = size;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => R.book && !turning && renderPage(true), 200);
}).observe($('viewer'));

/* ---------- vuốt / chạm ---------- */
const hasSelection = () => {
  const s = getSelection();
  return s && !s.isCollapsed && s.toString().trim().length > 0;
};
let touch = null;
const viewerEl = $('viewer');
viewerEl.addEventListener('touchstart', (e) => {
  if (e.touches.length !== 1 || turning) return (touch = null);
  const t = e.touches[0];
  touch = { x: t.clientX, y: t.clientY, t: Date.now(), hadSel: hasSelection(), drag: null, lastX: t.clientX, lastT: Date.now(), vx: 0 };
}, { passive: true });

viewerEl.addEventListener('touchmove', (e) => {
  if (!touch) return;
  if (e.touches.length !== 1) { touch.drag?.finish(false); touch = null; return; }
  const t = e.touches[0];
  const dx = t.clientX - touch.x, dy = t.clientY - touch.y;
  const now = Date.now();
  if (!touch.drag) {
    // chỉ bắt đầu kéo lật khi vuốt ngang ngay (nhấn giữ lâu là để chọn chữ)
    if (touch.hadSel || hasSelection() || now - touch.t > 450) return;
    if (Math.abs(dx) < 12 || Math.abs(dx) < 1.5 * Math.abs(dy)) return;
    if (viewerEl.scrollWidth > viewerEl.clientWidth + 2) return; // đang phóng to thì để cuộn
    touch.drag = beginTurn(dx < 0 ? 1 : -1);
    if (!touch.drag) { touch = null; return; }
    touch.x = t.clientX - Math.sign(dx) * 1; // bắt đầu đúng chỗ ngón tay
  }
  e.preventDefault();
  const W = $('stage').clientWidth;
  const d = t.clientX - touch.x;
  // mép tờ giấy chạy theo ngón tay
  const rel = Math.min(1, Math.max(-1, (touch.drag.dir > 0 ? 1 : -1) + (d / W) * 1.15));
  touch.drag.set(Math.acos(rel) / Math.PI);
  if (now > touch.lastT) touch.vx = (t.clientX - touch.lastX) / (now - touch.lastT);
  touch.lastX = t.clientX;
  touch.lastT = now;
}, { passive: false });

viewerEl.addEventListener('touchcancel', () => { touch?.drag?.finish(false); touch = null; });
viewerEl.addEventListener('touchend', (e) => {
  if (!touch) return;
  const start = touch;
  touch = null;
  if (start.drag) {
    const d = start.drag;
    const fling = Date.now() - start.lastT < 120 ? start.vx : 0;
    const complete = d.dir > 0 ? (d.p > 0.3 || fling < -0.35) && fling < 0.35 : (d.p < 0.7 || fling > 0.35) && fling > -0.35;
    d.finish(complete);
    return;
  }
  const t = e.changedTouches[0];
  const dx = t.clientX - start.x, dy = t.clientY - start.y, dt = Date.now() - start.t;
  if (start.hadSel || hasSelection()) return;
  if (Math.abs(dx) < 10 && Math.abs(dy) < 10 && dt < 350) {
    e.preventDefault(); // tránh "click" giả lặp chạy lại lần nữa
    handleTap(t.clientX, t.clientY);
  }
});
viewerEl.addEventListener('click', (e) => {
  // chuột trên máy tính
  if (hasSelection()) return;
  handleTap(e.clientX, e.clientY);
});

function handleTap(x, y) {
  if (turning) return;
  const p = $('page').getBoundingClientRect();
  const fx = (x - p.left) / p.width, fy = (y - p.top) / p.height;
  const hit = R.marks.find((m) => m.page === R.page && m.rects.some((r) => fx >= r.x && fx <= r.x + r.w && fy >= r.y - 0.004 && fy <= r.y + r.h + 0.004));
  if (hit) return openNoteDialog(hit);
  const v = viewerEl.getBoundingClientRect();
  const zoomed = viewerEl.scrollWidth > viewerEl.clientWidth + 2;
  // chạm mép trái / phải để lật trang (khi chưa phóng to); chạm giữa để ẩn/hiện thanh công cụ
  if (!zoomed && x < v.left + v.width * 0.25) turnPage(-1);
  else if (!zoomed && x > v.right - v.width * 0.25) turnPage(1);
  else $('reader').classList.toggle('immersive');
}

/* =====================  CHỌN CHỮ → BÔI VÀNG / GHI CHÚ  ===================== */
// gộp các ô chữ cùng dòng lại cho gọn
function selectionRects() {
  const s = getSelection();
  if (!s || s.isCollapsed || !s.rangeCount) return null;
  const tl = $('textLayer');
  const range = s.getRangeAt(0);
  if (!tl.contains(range.commonAncestorContainer) && range.commonAncestorContainer !== tl) return null;
  const p = $('page').getBoundingClientRect();
  const raw = [...range.getClientRects()]
    .map((r) => ({ l: Math.max(r.left, p.left), t: Math.max(r.top, p.top), r: Math.min(r.right, p.right), b: Math.min(r.bottom, p.bottom) }))
    .filter((r) => r.r - r.l > 1 && r.b - r.t > 1 && r.b - r.t < p.height * 0.2);
  if (!raw.length) return null;
  raw.sort((a, b) => a.t - b.t || a.l - b.l);
  const lines = [];
  for (const r of raw) {
    const h = r.b - r.t;
    const line = lines.find((L) => Math.abs((L.t + L.b) / 2 - (r.t + r.b) / 2) < h * 0.5);
    if (line) {
      line.l = Math.min(line.l, r.l); line.r = Math.max(line.r, r.r);
      line.t = Math.min(line.t, r.t); line.b = Math.max(line.b, r.b);
    } else lines.push({ ...r });
  }
  const rects = lines.map((L) => ({
    x: (L.l - p.left) / p.width, y: (L.t - p.top) / p.height,
    w: (L.r - L.l) / p.width, h: (L.b - L.t) / p.height,
  }));
  const text = s.toString().replace(/\s+/g, ' ').trim();
  return text ? { rects, text } : null;
}

let selTimer;
document.addEventListener('selectionchange', () => {
  clearTimeout(selTimer);
  selTimer = setTimeout(() => {
    if (!R.book) return;
    const sel = selectionRects();
    if (sel) {
      R.sel = sel;
      $('selBar').hidden = false;
    } else if (!hasSelection()) {
      $('selBar').hidden = true;
    }
  }, 200);
});
function hideSelBar() {
  $('selBar').hidden = true;
  R.sel = null;
}
function clearSelection() {
  getSelection()?.removeAllRanges();
  hideSelBar();
}
// giữ vùng chọn khi bấm nút trên thanh công cụ
$('selBar').addEventListener('mousedown', (e) => e.preventDefault());
$('selBar').addEventListener('touchstart', (e) => { if (e.target.closest('button')) e.preventDefault(); }, { passive: false });
$('selBar').addEventListener('touchend', (e) => {
  const b = e.target.closest('button');
  if (b) { e.preventDefault(); b.click(); }
});
$('selCancel').addEventListener('click', clearSelection);

async function addMark(note = '') {
  const sel = R.sel || selectionRects();
  if (!sel) return null;
  const m = { id: uid(), bookId: R.book.id, page: R.page, rects: sel.rects, text: sel.text, note, createdAt: Date.now() };
  await put('marks', m);
  R.marks.push(m);
  clearSelection();
  drawMarks();
  return m;
}
$('hlBtn').addEventListener('click', async () => {
  if (await addMark()) toast('Đã bôi vàng', 1200);
});
$('noteBtn').addEventListener('click', () => {
  const sel = R.sel || selectionRects();
  if (!sel) return;
  openNoteDialog({ id: null, text: sel.text, note: '', _sel: sel });
});

/* ---------- hộp ghi chú ---------- */
let editing = null;
function openNoteDialog(m) {
  editing = m;
  $('noteQuote').textContent = m.text;
  $('noteText').value = m.note || '';
  $('noteDelete').hidden = !m.id;
  $('noteDelete').textContent = m.note ? 'Xoá' : 'Xoá bôi vàng';
  $('noteDialog').hidden = false;
  setTimeout(() => $('noteText').focus(), 50);
}
function closeNoteDialog() {
  $('noteDialog').hidden = true;
  editing = null;
}
$('noteCancel').addEventListener('click', closeNoteDialog);
$('noteDialog').addEventListener('click', (e) => { if (e.target === $('noteDialog')) closeNoteDialog(); });
$('noteSave').addEventListener('click', async () => {
  const note = $('noteText').value.trim();
  if (!editing.id) {
    R.sel = editing._sel;
    await addMark(note);
  } else {
    editing.note = note;
    await put('marks', editing);
    drawMarks();
  }
  closeNoteDialog();
  toast('Đã lưu', 1200);
});
$('noteDelete').addEventListener('click', async () => {
  if (!editing?.id) return;
  await del('marks', editing.id);
  R.marks = R.marks.filter((m) => m.id !== editing.id);
  drawMarks();
  closeNoteDialog();
  renderNotesList();
});

/* ---------- danh sách ghi chú ---------- */
function renderNotesList() {
  const list = $('notesList');
  const marks = [...R.marks].sort((a, b) => a.page - b.page || a.rects[0].y - b.rects[0].y);
  if (!marks.length) {
    list.innerHTML = '<div class="notes-empty">Chưa có đoạn nào được bôi vàng hay ghi chú. Nhấn giữ lên chữ trong sách để chọn câu.</div>';
    return;
  }
  list.innerHTML = '';
  for (const m of marks) {
    const el = document.createElement('div');
    el.className = 'note-item';
    el.innerHTML = `<div class="pg">Trang ${m.page}</div><div><span class="q">${esc(m.text)}</span></div>${m.note ? `<div class="n">✎ ${esc(m.note)}</div>` : ''}`;
    el.addEventListener('click', async () => {
      $('notesPanel').hidden = true;
      if (m.page !== R.page) await goTo(m.page);
      flashMark(m.id);
    });
    list.appendChild(el);
  }
}
$('notesBtn').addEventListener('click', () => {
  renderNotesList();
  $('notesPanel').hidden = false;
});
$('notesClose').addEventListener('click', () => ($('notesPanel').hidden = true));
$('notesPanel').addEventListener('click', (e) => { if (e.target === $('notesPanel')) $('notesPanel').hidden = true; });

/* ---------- đi đến trang ---------- */
$('pageInfo').addEventListener('click', () => {
  $('gotoInput').value = R.page;
  $('gotoInput').max = R.pdf.numPages;
  $('gotoDialog').hidden = false;
  setTimeout(() => $('gotoInput').select(), 50);
});
const doGoto = () => {
  const n = parseInt($('gotoInput').value, 10);
  $('gotoDialog').hidden = true;
  if (n) goTo(n);
};
$('gotoOk').addEventListener('click', doGoto);
$('gotoInput').addEventListener('keydown', (e) => e.key === 'Enter' && doGoto());
$('gotoCancel').addEventListener('click', () => ($('gotoDialog').hidden = true));

/* ---------- lưu khi rời app ---------- */
document.addEventListener('visibilitychange', () => { if (document.hidden) saveProgress(); });
window.addEventListener('pagehide', saveProgress);

/* =====================  KHỞI ĐỘNG  ===================== */
(async () => {
  try {
    db = await openDB();
  } catch (err) {
    toast('Trình duyệt không cho lưu dữ liệu: ' + (err.message || err), 0);
    return;
  }
  await renderLibrary();
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  window.__app = { R, goTo, openBook, getAll }; // dùng khi kiểm thử
})();
