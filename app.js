'use strict';
/* ================================================================
   MultiPoint — Punto de Venta (SPA vanilla)
   Modo servidor: API /api/* (Rust + MySQL/MariaDB)
   Modo web:      localStorage (GitHub Pages / file://)
   ================================================================ */

/* ---------------- utilidades ---------------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const APP_VERSION = '2.7.0';
const now = () => Date.now();
const money = (n) => (S.config.currency || '$') + round2(n || 0).toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtDT = (ms) => (ms ? new Date(Number(ms)).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const fmtD = (ms) => (ms ? new Date(Number(ms)).toLocaleDateString('es-CO') : '—');
const dayStart = (d = new Date()) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); };
const dayEnd = (d = new Date()) => { const x = new Date(d); x.setHours(23, 59, 59, 999); return x.getTime(); };
const toDateInput = (ms) => new Date(ms).toISOString().slice(0, 10);

/* ---------------- estado ---------------- */
const S = {
  user: null,
  view: 'venta',
  config: {},
  products: [],
  departments: [],
  customers: [],
  register: null,
  openTickets: [],
  cart: { ticket: null, lines: [] },
  lastClosed: null,
  lastInvoiceTicket: null,
};

const PERMS = {
  admin: ['venta', 'productos', 'inventario', 'clientes', 'compras', 'caja', 'reportes', 'factura', 'usuarios', 'config'],
  supervisor: ['venta', 'productos', 'inventario', 'clientes', 'compras', 'caja', 'reportes', 'factura', 'config'],
  vendedor: ['venta', 'productos', 'inventario', 'clientes'],
  cajero: ['venta', 'clientes', 'caja'],
};
const TITLES = {
  venta: 'Venta', productos: 'Productos', inventario: 'Inventario', clientes: 'Clientes',
  compras: 'Compras', caja: 'Caja', reportes: 'Reportes', factura: 'Facturación',
  usuarios: 'Usuarios', config: 'Configuración',
};
const RES = ['users', 'departments', 'products', 'inventory_movements', 'registers', 'tickets',
  'customers', 'customer_payments', 'ticket_returns', 'suppliers', 'purchases', 'purchase_lines', 'invoices'];

/* ---------------- hash de contraseñas (modo local) - Argon2id ---------------- */
let argon2Module = null;
async function loadArgon2() {
  if (argon2Module) return argon2Module;
  // Cargar argon2-browser desde CDN (ESM)
  const { default: Argon2 } = await import('https://cdn.jsdelivr.net/npm/argon2-browser@1.15.3/+esm');
  argon2Module = Argon2;
  return argon2Module;
}

async function hashPass(salt, pass) {
  try {
    const Argon2 = await loadArgon2();
    // Argon2id: salt + pass, tiempo=3 iteraciones, memoria=65536 KiB (64 MiB), paralelismo=4
    const hash = await Argon2.hash({
      pass,
      salt,
      type: Argon2.ArgonType.Argon2id,
      time: 3,
      mem: 65536,
      parallelism: 4,
      hashLen: 32,
      outputType: Argon2.OutputType.Encoded  // string $argon2id$v=19$...
    });
    return hash.encoded;
  } catch (e) {
    console.warn('[hashPass] Argon2 falló, fallback SHA-256:', e);
    // Fallback a SHA-256 (mismo comportamiento previo)
    try {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + ':' + pass));
      return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch (e2) {
      let h = 5381;
      for (const c of salt + ':' + pass) h = ((h << 5) + h + c.charCodeAt(0)) >>> 0;
      return 'd' + h.toString(16);
    }
  }
}

// Para verificar un hash existente (argon2 o sha256)
async function verifyPass(storedHash, salt, pass) {
  if (storedHash.startsWith('$argon2')) {
    const Argon2 = await loadArgon2();
    return Argon2.verify({ encoded: storedHash, pass });
  }
  // SHA-256 legacy
  const h = await hashPass(salt, pass);
  return h === storedHash;
}

/* ================================================================
   Store: fachada única de datos (servidor o localStorage)
   ================================================================ */
const Store = {
  mode: 'local',
  token: null,
  user: null,

  async init() {
    this.token = localStorage.getItem('mp.token') || null;
    try {
      const r = await fetch('api/health', { cache: 'no-store' });
      const j = await r.json();
      if (j && j.mode === 'server') {
        this.mode = 'server';
        if (this.token) {
          try { this.user = await this.me(); } catch (e) { this.token = null; localStorage.removeItem('mp.token'); }
        }
        return;
      }
    } catch (e) { /* sin servidor → local */ }
    this.mode = 'local';
    await seedLocal();
    if (this.token && this.token.startsWith('u:')) {
      const id = Number(this.token.slice(2));
      this.user = getLColl('users').find((u) => u.id === id && u.active) || null;
      if (!this.user) this.token = null;
    }
  },

  async req(method, path, body) {
    const r = await fetch(path, {
      method,
      headers: Object.assign({ 'Content-Type': 'application/json' }, this.token ? { Authorization: 'Bearer ' + this.token } : {}),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let j = null;
    try { j = await r.json(); } catch (e) { /* no json */ }
    if (!r.ok) throw new Error((j && j.error) || 'error ' + r.status);
    return j;
  },

  async login(username, password) {
    if (this.mode === 'server') {
      const j = await this.req('POST', 'api/auth/login', { username, password });
      this.token = j.token; this.user = j.user;
      localStorage.setItem('mp.token', this.token);
      return j.user;
    }
    const uname = String(username).trim().toLowerCase();
    const u = getLColl('users').find((x) => x.username === uname && x.active);
    if (!u) throw new Error('usuario o contraseña incorrectos');
    // Si el hash es de bcrypt (traído del servidor .exe), no se puede verificar
    // con hashPass del modo local: aceptar el login y pedir cambio de contraseña.
    if (u.password_hash && String(u.password_hash).startsWith('$2')) {
      this.token = 'u:' + u.id; this.user = u;
      localStorage.setItem('mp.token', this.token);
      toast('Contraseña importada del servidor: cámbiela en Usuarios');
      return u;
    }
    const ok = await verifyPass(u.password_hash, u.salt, password);
    if (!ok) throw new Error('usuario o contraseña incorrectos');
    this.token = 'u:' + u.id; this.user = u;
    localStorage.setItem('mp.token', this.token);
    return u;
  },

  async logout() {
    if (this.mode === 'server' && this.token) { try { await this.req('POST', 'api/auth/logout', {}); } catch (e) { /* nada */ } }
    this.token = null; this.user = null;
    localStorage.removeItem('mp.token');
  },

  async me() { return this.req('GET', 'api/auth/me'); },

  async list(res, params) {
    if (this.mode === 'server') {
      const q = params ? '?' + new URLSearchParams(params).toString() : '';
      return this.req('GET', `api/${res}${q}`);
    }
    let arr = getLColl(res);
    if (res === 'tickets') arr = arr.map((t) => ({ ...t, lines: t.lines || [] }));
    if (params) {
      if (params.from && params.to) {
        const col = { registers: 'opened_at', purchases: 'created_at', inventory_movements: 'created_at', customers: 'created_at', customer_payments: 'created_at', invoices: 'created_at', tickets: 'opened_at' }[res];
        if (col) arr = arr.filter((x) => x[col] >= Number(params.from) && x[col] <= Number(params.to));
      }
      for (const k of ['ticket_id', 'product_id', 'customer_id', 'purchase_id']) {
        if (params[k]) arr = arr.filter((x) => Number(x[k]) === Number(params[k]));
      }
    }
    return arr.sort((a, b) => (a.id || 0) - (b.id || 0));
  },

  async registerCurrent() {
    if (this.mode === 'server') return this.req('GET', 'api/registers/current');
    return getLColl('registers').find((r) => r.status === 'abierto') || null;
  },
  async registerOpen(opening_amount, name, cashier_id) {
    if (this.mode === 'server') return this.req('POST', 'api/registers/open', { opening_amount, name: name || 'Caja 1', cashier_id: cashier_id || null });
    const open = getLColl('registers').find((r) => r.status === 'abierto');
    if (open) throw new Error('ya hay una caja abierta');
    const cid = cashier_id || (this.user && this.user.id) || null;
    return this.save('registers', { name: name || 'Caja 1', opened_at: now(), closed_at: null, status: 'abierto', opening_amount: Number(opening_amount || 0), expected_cash: null, counted_cash: null, user_id: (this.user && this.user.id) || null, cashier_id: cid, closed_by: null, notes: '' });
  },
  async registerSummary(id) {
    if (this.mode === 'server') return this.req('GET', `api/registers/summary?id=${id}`);
    const reg = getLColl('registers').find((r) => Number(r.id) === Number(id));
    if (!reg) throw new Error('caja no encontrada');
    const mine = getLColl('tickets').filter((t) => Number(t.register_id) === Number(id) && t.status === 'cerrado');
    const by = (m) => mine.filter((t) => t.payment_method === m).reduce((s, t) => s + Number(t.total || 0), 0);
    const efectivo_t = by('efectivo'), tarjeta = by('tarjeta'), otro = by('otro');
    const cred = mine.filter((t) => t.payment_method === 'credito');
    const credito = cred.reduce((s, t) => s + Number(t.total || 0), 0);
    const abonos_credito = cred.reduce((s, t) => s + Number(t.paid || 0), 0);
    const efectivo = round2(efectivo_t + abonos_credito);
    return { register: reg, summary: { tickets: mine.length, efectivo_tickets: efectivo_t, tarjeta, otro, credito, abonos_credito, ventas_dia: round2(efectivo_t + tarjeta + otro + credito), efectivo_en_caja: efectivo, expected_cash: round2(Number(reg.opening_amount || 0) + efectivo) } };
  },
  async registerClose(id, counted_cash, notes) {
    if (this.mode === 'server') return this.req('POST', 'api/registers/close', { id, counted_cash, notes: notes || '' });
    const { register: reg, summary } = await this.registerSummary(id);
    if (reg.status !== 'abierto') throw new Error('la caja ya está cerrada');
    const closed = { ...reg, status: 'cerrado', closed_at: now(), expected_cash: summary.expected_cash, counted_cash: Number(counted_cash || 0), notes: notes || '', closed_by: (this.user && this.user.id) || null };
    return { register: await this.put('registers', closed), summary };
  },

  async save(res, obj) {
    if (this.mode === 'server') return this.req('POST', `api/${res}`, obj);
    const arr = getLColl(res);
    const o = { ...obj };
    o.id = nextLCollId(res);
    if (res === 'users') return saveLocalUser(o, true);
    if (res === 'tickets') { arr.push(o); setLColl(res, arr); return o; }
    arr.push(o);
    setLColl(res, arr);
    return o;
  },

  async put(res, obj) {
    // tickets: la cancelación/devolución pasa por saveTicket (restaura stock)
    if (res === 'tickets') {
      if (this.mode === 'server') {
        const det = await this.ticketDetail(obj.id);
        return this.req('PUT', `api/tickets/${obj.id}`, { ticket: { ...det.ticket, ...obj }, lines: det.lines });
      }
      const old = getLColl('tickets').find((x) => Number(x.id) === Number(obj.id));
      if (!old) throw new Error('no encontrado');
      return this.saveTicket({ ...old, ...obj }, old.lines || []);
    }
    if (this.mode === 'server') return this.req('PUT', `api/${res}/${obj.id}`, obj);
    const arr = getLColl(res);
    const i = arr.findIndex((x) => Number(x.id) === Number(obj.id));
    if (i < 0) throw new Error('no encontrado');
    if (res === 'users') { arr[i] = await saveLocalUser({ ...arr[i], ...obj }, false); setLColl(res, arr); return arr[i]; }
    arr[i] = { ...arr[i], ...obj };
    setLColl(res, arr);
    return arr[i];
  },

  async del(res, id) {
    if (this.mode === 'server') return this.req('DELETE', `api/${res}/${id}`);
    setLColl(res, getLColl(res).filter((x) => Number(x.id) !== Number(id)));
    if (res === 'tickets') setLColl('ticket_lines', getLColl('ticket_lines').filter((x) => Number(x.ticket_id) !== Number(id)));
    return { ok: true };
  },

  async ticketDetail(id) {
    if (this.mode === 'server') return this.req('GET', `api/tickets/${id}`);
    const t = getLColl('tickets').find((x) => Number(x.id) === Number(id));
    if (!t) throw new Error('ticket no encontrado');
    return { ticket: t, lines: t.lines || [] };
  },

  /* devolución parcial: reduce partidas/totales, restaura stock y deja constancia */
  async ticketReturn(id, items, note) {
    const det = await this.ticketDetail(id);
    const t = { ...det.ticket };
    const lines = (det.lines || []).map((l) => ({ ...l }));
    if (t.status !== 'cerrado') throw new Error('Solo se pueden devolver tickets cerrados');
    let amount = 0, discSum = 0, pct = Number(S.config.tax_pct || 19);
    const refunded = [];
    for (const it of items) {
      const l = lines[Number(it.index)];
      const q = Number(it.qty) || 0;
      if (!l || q <= 0) continue;
      if (q > Number(l.qty)) throw new Error('La cantidad supera la partida');
      const raw = q * Number(l.price || 0), dp = Number(l.discount_pct || 0);
      const disc = round2(raw * dp / 100);
      amount += round2(raw - disc);
      discSum += disc;
      pct = Number(l.tax_pct || pct);
      refunded.push({ ...l, qty: q });
      const left = round2(Number(l.qty) - q);
      l.qty = left;
      l.line_total = round2(left * Number(l.price || 0) * (1 - dp / 100));
    }
    if (amount <= 0) throw new Error('Sin cantidades a devolver');
    amount = round2(amount);
    const tax = round2(amount - amount / (1 + pct / 100));
    t.subtotal = round2(Math.max(0, Number(t.subtotal || 0) - (amount - tax)));
    t.discount = round2(Math.max(0, Number(t.discount || 0) - discSum));
    t.tax = round2(Math.max(0, Number(t.tax || 0) - tax));
    t.total = round2(Math.max(0, Number(t.total || 0) - amount));
    t.paid = round2(Math.max(0, Number(t.paid || 0) - amount));
    const remaining = lines.filter((l) => Number(l.qty) > 0);
    if (this.mode === 'server') {
      return this.req('POST', `api/tickets/${id}/return`, { items, note: note || '' });
    }
    applyStock({ number: t.number, user_id: t.user_id, lines: refunded }, 1, `Devolución parcial ticket #${t.number || ''}`);
    await this.saveTicket(t, remaining);
    const ret = await this.save('ticket_returns', { ticket_id: Number(id), amount, note: note || '', user_id: (this.user && this.user.id) || null, created_at: now() });
    return { ticket: t, lines: remaining, return: ret, amount };
  },

  /* guarda (crea o actualiza) un ticket con sus líneas; en servidor la
     transición a cerrado descuenta stock; en local se replica aquí */
  async saveTicket(ticket, lines) {
    if (this.mode === 'server') return this.req('POST', 'api/tickets', { ticket, lines });
    const arr = getLColl('tickets');
    const isNew = !ticket.id;
    let old = null;
    let t = { ...ticket };
    if (isNew) {
      t.id = nextLCollId('tickets');
      t.number = (arr.reduce((m, x) => Math.max(m, x.number || 0), 0) || 0) + 1;
      t.opened_at = t.opened_at || now();
      t.user_id = t.user_id || (this.user && this.user.id) || null;
      t.status = t.status || 'abierto';
    } else {
      old = arr.find((x) => Number(x.id) === Number(t.id));
    }
    t.lines = lines.map((l) => ({ ...l, ticket_id: t.id }));
    if (isNew) arr.push(t);
    else Object.assign(old, t);
    // transiciones de stock (espejo del servidor)
    const newStatus = t.status, oldStatus = old ? old.status : 'abierto';
    if (newStatus === 'cerrado' && oldStatus !== 'cerrado') applyStock(t, -1);
    if (newStatus === 'cancelado' && oldStatus === 'cerrado') applyStock(t, 1);
    setLColl('tickets', arr);
    return { ticket: t, lines: t.lines };
  },

  async savePurchase(purchase, lines) {
    if (this.mode === 'server') return this.req('POST', 'api/purchases', { purchase, lines });
    const arr = getLColl('purchases');
    const p = { ...purchase, id: nextLCollId('purchases'), created_at: purchase.created_at || now(), user_id: purchase.user_id || (this.user && this.user.id) };
    const stored = [];
    const movs = getLColl('inventory_movements');
    for (const l of lines) {
      const lo = { ...l, id: nextLCollId('purchase_lines'), purchase_id: p.id };
      stored.push(lo);
      if (lo.product_id) {
        const prod = getLColl('products').find((x) => Number(x.id) === Number(lo.product_id));
        if (prod) {
          prod.stock = round2((prod.stock || 0) + (lo.qty || 0));
          setLColl('products', getLColl('products'));
          movs.push({ id: nextLCollId('inventory_movements'), product_id: prod.id, type: 'entrada', qty: lo.qty, reason: 'Compra #' + p.id, ref: String(p.id), user_id: p.user_id, created_at: now() });
        }
      }
    }
    setLColl('inventory_movements', movs);
    const pl = getLColl('purchase_lines').concat(stored);
    setLColl('purchase_lines', pl);
    arr.push(p);
    setLColl('purchases', arr);
    return { purchase: p, lines: stored };
  },

  async reportSales(from, to) {
    if (this.mode === 'server') return this.req('GET', `api/reports/sales?from=${from}&to=${to}`);
    const ts = getLColl('tickets').filter((t) => t.status === 'cerrado' && t.closed_at >= from && t.closed_at <= to);
    return { tickets: ts.map((t) => ({ ticket: t, lines: t.lines || [] })) };
  },

  async getConfig() {
    if (this.mode === 'server') return this.req('GET', 'api/config');
    return { ...(getLColl('config')[0] || {}) };
  },
  async setConfig(obj) {
    if (this.mode === 'server') return this.req('PUT', 'api/config', obj);
    setLColl('config', [obj]);
    return { ok: true };
  },

  async scale(port) { return this.req('GET', 'api/scale' + (port ? '?port=' + encodeURIComponent(port) : '')); },
};

/* ---------------- localStorage helper ---------------- */
const LC_KEY = (r) => 'mp.' + r;
function getLColl(r) { try { return JSON.parse(localStorage.getItem(LC_KEY(r))) || []; } catch (e) { return []; } }
function setLColl(r, v) { localStorage.setItem(LC_KEY(r), JSON.stringify(v)); }
function nextLCollId(r) { return getLColl(r).reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1; }

async function saveLocalUser(o, isNew) {
  if (isNew) o.id = nextLCollId('users');
  if (o.password) {
    o.salt = o.salt || Math.random().toString(36).slice(2, 10);
    o.password_hash = await hashPass(o.salt, o.password);
    delete o.password;
  }
  const arr = getLColl('users');
  const i = arr.findIndex((x) => Number(x.id) === Number(o.id));
  if (i >= 0) arr[i] = { ...arr[i], ...o }; else arr.push(o);
  setLColl('users', arr);
  return o;
}

function applyStock(ticket, sign, reason) {
  const prods = getLColl('products');
  const movs = getLColl('inventory_movements');
  for (const l of ticket.lines || []) {
    if (!l.product_id) continue;
    const p = prods.find((x) => Number(x.id) === Number(l.product_id));
    if (p) p.stock = round2((p.stock || 0) + sign * (l.qty || 0));
    movs.push({
      id: nextLCollId('inventory_movements'), product_id: l.product_id,
      type: sign > 0 ? 'entrada' : 'salida', qty: l.qty,
      reason: reason || (sign > 0 ? 'Cancelación de ticket #' : 'Venta ticket #') + (ticket.number || ''),
      ref: String(ticket.number || ''), user_id: ticket.user_id, created_at: now(),
    });
  }
  setLColl('products', prods);
  setLColl('inventory_movements', movs);
}

async function seedLocal() {
  if (localStorage.getItem('mp.seeded')) { migrateLocal(); return; }
  // Misma lista que usa el servidor (seed.json embebido en el .exe).
  let seed;
  try {
    seed = await (await fetch('seed.json', { cache: 'no-store' })).json();
  } catch (e) {
    return; // sin seed.json no se marca como sembrado: se reintenta al abrir
  }
  localStorage.setItem('mp.seeded', '1');
  setLColl('departments', seed.departments.map((name, i) => ({ id: i + 1, name, sort: i })));
  setLColl('products', seed.products.map((p, i) => ({
    id: i + 1, sku: p.sku, name: p.name, department_id: p.dept, barcode: '', cost: p.cost,
    price: p.price, tax_pct: 19, stock: p.stock, unit: p.unit, min_stock: 5, active: 1,
  })));
  setLColl('config', [{
    business_name: 'Mi Negocio', business_nit: '900000000-1', business_address: '', business_phone: '',
    ticket_header: '', ticket_footer: '¡Gracias por su compra!', tax_pct: '19', currency: '$',
    scale_port: '', scale_baud: '9600', print_port: '', print_baud: '9600',
  }]);
  // usuario inicial admin/admin
  (async () => {
    const salt = Math.random().toString(36).slice(2, 10);
    setLColl('users', [{
      id: 1, username: 'admin', name: 'Administrador', role: 'admin', active: 1,
      salt, password_hash: await hashPass(salt, 'admin'), created_at: now(),
    }]);
  })();
}

/// Migración única de datos locales al contexto colombiano (NIT, IVA 19).
function migrateLocal() {
  if (localStorage.getItem('mp.locale_co')) return;
  localStorage.setItem('mp.locale_co', '1');
  const cfg = getLColl('config')[0];
  if (cfg) {
    if (cfg.business_rfc && !cfg.business_nit) cfg.business_nit = cfg.business_rfc;
    delete cfg.business_rfc;
    if (/XAXX/.test(cfg.business_nit || '')) cfg.business_nit = '900000000-1';
    if (String(cfg.tax_pct) === '16') cfg.tax_pct = '19';
    setLColl('config', [cfg]);
  }
  setLColl('products', getLColl('products').map((p) => (Number(p.tax_pct) === 16 ? { ...p, tax_pct: 19 } : p)));
  setLColl('customers', getLColl('customers').map((c) => (c.rfc && !c.nit ? { ...c, nit: c.rfc } : c)));
}

/* ================================================================
   UI helpers
   ================================================================ */
function toast(msg, err) {
  const d = document.createElement('div');
  d.className = 'toast' + (err ? ' err' : '');
  d.textContent = msg;
  $('#toast-root').appendChild(d);
  setTimeout(() => d.remove(), 3500);
}
function modal(html) {
  $('#modal-root').innerHTML = `<div class="modal-bg"><div class="modal">${html}</div></div>`;
  const bg = $('.modal-bg');
  bg.addEventListener('mousedown', (e) => { if (e.target === bg) closeModal(); });
  return $('.modal');
}
function closeModal() { $('#modal-root').innerHTML = ''; }

function aboutModal() {
  const m = modal(`
    <div class="about">
      <svg viewBox="0 0 64 64" width="64" height="64" role="img" aria-label="MultiPoint">
        <rect x="2" y="2" width="60" height="60" rx="14" fill="#16a34a"/>
        <path d="M15 47V17h6.5L32 34l10.5-17H49v30h-6.5V28.5L34 42h-4L21.5 28.5V47z" fill="#fff"/>
      </svg>
      <h3>MultiPoint</h3>
      <div class="muted">Punto de Venta · v${APP_VERSION}</div>
      <p>Software de punto de venta para Colombia: ventas, inventario, clientes, compras, caja,
        reportes y facturación electrónica simulada (no fiscal).</p>
      <div class="about-meta">
        <div><span class="muted">Desarrollador</span><b>Jeyson Zuñiga (JZG Apps)</b></div>
        <div><span class="muted">Perfil</span><b>Desarrollador de software</b></div>
        <div><span class="muted">Correo</span><a href="mailto:jdzunigag@sena.edu.co">jdzunigag@sena.edu.co</a></div>
        <div><span class="muted">GitHub</span><a href="https://github.com/jzgapps" target="_blank" rel="noopener">github.com/jzgapps</a></div>
      </div>
      <div class="muted small">© 2026 Jeyson Zuñiga. Uso educativo/personal.</div>
    </div>
    <div class="modal-actions"><button class="btn btn-primary" id="about-close">Cerrar</button></div>`);
  $('#about-close', m).onclick = closeModal;
}

/* ---------------- cálculo de totales ---------------- */
function computeTotals(lines) {
  const pct = Number(S.config.tax_pct || 19);
  let raw = 0, disc = 0;
  for (const l of lines) {
    const base = (Number(l.qty) || 0) * (Number(l.price) || 0);
    raw += base;
    disc += base * ((Number(l.discount_pct) || 0) / 100);
  }
  const total = round2(raw - disc);
  const tax = round2(total - total / (1 + pct / 100));
  const subtotal = round2(total - tax);
  return { subtotal, discount: round2(disc), tax, total, tax_pct: pct };
}

/* ================================================================
   Login / arranque
   ================================================================ */
async function boot() {
  await Store.init();
  $('#login-mode').textContent = Store.mode === 'server'
    ? 'Modo servidor · base de datos MySQL/MariaDB'
    : 'Modo web · los datos se guardan en este navegador (localStorage)';
  $('#login-ver').textContent = 'v' + APP_VERSION;
  $('#login-about').onclick = aboutModal;
  if (Store.user) return showApp();
  $('#login').classList.remove('hidden');
  $('#login-user').focus();
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-error').textContent = '';
  try {
    const u = await Store.login($('#login-user').value, $('#login-pass').value);
    Store.user = u;
    showApp();
  } catch (err) {
    $('#login-error').textContent = err.message;
  }
});

function showApp() {
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  const u = Store.user || {};
  $('#user-name').textContent = u.name || u.username || '';
  $('#user-role').textContent = u.role || '';
  $('#sidebar-mode').textContent = Store.mode === 'server' ? 'servidor · MySQL/MariaDB' : 'web · localStorage';
  $('#app-ver').textContent = 'v' + APP_VERSION;
  const allowed = PERMS[u.role] || ['venta'];
  $$('#nav a').forEach((a) => a.classList.toggle('disabled', !allowed.includes(a.dataset.view)));
  $('#btn-logout').onclick = async () => { await Store.logout(); location.reload(); };
  $('#btn-about').onclick = aboutModal;
  Store.getConfig().then((c) => { S.config = c || {}; });
  navigate(allowed.includes('venta') ? 'venta' : allowed[0]);
}

$('#nav').addEventListener('click', (e) => {
  const a = e.target.closest('a[data-view]');
  if (!a) return;
  e.preventDefault();
  navigate(a.dataset.view);
});

async function navigate(view) {
  const allowed = PERMS[(Store.user || {}).role] || [];
  if (!allowed.includes(view)) view = allowed[0] || 'venta';
  S.view = view;
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === view));
  $('#view-title').textContent = TITLES[view] || view;
  $('#view').innerHTML = '<div class="empty">Cargando…</div>';
  try {
    await ({
      venta: renderVenta, productos: renderProductos, inventario: renderInventario,
      clientes: renderClientes, compras: renderCompras, caja: renderCaja,
      reportes: renderReportes, factura: renderFactura, usuarios: renderUsuarios,
      config: renderConfig,
    }[view] || renderVenta)();
  } catch (err) {
    $('#view').innerHTML = `<div class="empty bad">Error: ${esc(err.message)}</div>`;
  }
}

async function refreshRegisterChip() {
  try {
    S.register = await Store.registerCurrent();
    const chip = $('#register-chip');
    if (S.register) {
      const name = S.register.name || 'Caja';
      chip.textContent = `${name} abierta · ${fmtDT(S.register.opened_at)}`;
      chip.className = 'chip ok';
    } else {
      chip.textContent = 'Caja cerrada';
      chip.className = 'chip';
    }
  } catch (e) { /* sin caja info */ }
}

/* ================================================================
   VENTA
   ================================================================ */
function blankTicket() {
  return {
    id: null, number: null, status: 'abierto', opened_at: now(), closed_at: null,
    customer_id: null, user_id: (Store.user && Store.user.id) || null,
    register_id: S.register ? S.register.id : null,
    subtotal: 0, discount: 0, tax: 0, total: 0, paid: 0, change_amt: 0,
    payment_method: 'efectivo', comment: '',
  };
}

async function renderVenta() {
  await refreshRegisterChip();
  S.products = await Store.list('products');
  S.departments = await Store.list('departments');
  S.customers = await Store.list('customers');
  const all = await Store.list('tickets');
  S.openTickets = all.filter((t) => t.status === 'abierto');
  if (!S.cart.ticket) S.cart = { ticket: blankTicket(), lines: [] };
  if (S.cart.ticket.id) {
    const still = S.openTickets.find((t) => Number(t.id) === Number(S.cart.ticket.id));
    if (!still) S.cart = { ticket: blankTicket(), lines: [] };
  }

  $('#view').innerHTML = `
  <div class="ticket-tabs" id="ticket-tabs"></div>
  <div class="pos">
    <div>
      <div class="card">
        <div class="row">
          <input id="pos-search" class="pos-search" placeholder="Escanea o escribe código / nombre y Enter…" autofocus>
          <button class="btn" id="btn-scale" title="Leer báscula">⚖ Báscula</button>
        </div>
        <div id="search-results" class="search-results hidden"></div>
        <div id="cart-wrap" style="margin-top:10px"></div>
      </div>
      <div class="card">
        <div class="row spread">
          <div class="row">
            <label class="fl" style="margin:0">Cliente:</label>
            <select id="pos-customer" style="min-width:220px"></select>
            <input id="pos-customer-id" placeholder="NIT / Cédula (F3)" style="width:170px" autocomplete="off">
          </div>
          <div class="row">
            <input id="pos-comment" placeholder="Nota del ticket (opcional)" style="width:260px" value="${esc(S.cart.ticket.comment || '')}">
          </div>
        </div>
        <div id="customer-results" class="search-results hidden"></div>
      </div>
    </div>
    <div>
      <div class="totals" id="totals"></div>
      <div class="card" style="margin-top:12px">
        <div class="row" style="gap:8px">
          <button class="btn btn-block" id="btn-pendiente">⏸ Guardar pendiente</button>
          <button class="btn btn-bad btn-block" id="btn-clear">🗑 Limpiar</button>
        </div>
        <button class="btn btn-block" id="btn-cotiza" style="margin-top:8px">📋 Guardar como cotización</button>
        <button class="btn btn-block" id="btn-hist" style="margin-top:8px">📄 Historial / último ticket</button>
        <button class="btn btn-ok btn-lg btn-block" id="btn-cobrar" style="margin-top:10px">Cobrar (F12)</button>
      </div>
    </div>
  </div>`;

  const sel = $('#pos-customer');
  const pintarClientes = () => {
    sel.innerHTML = '<option value="">Consumidor final</option>' +
      S.customers.map((c) => `<option value="${c.id}">${esc(c.name)}${c.nit ? ' — ' + esc(c.nit) : ''}</option>`).join('');
  };
  pintarClientes();
  sel.value = S.cart.ticket.customer_id || '';
  const cid = $('#pos-customer-id');
  const cidBox = $('#customer-results');
  const normId = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const pickCustomer = (c) => {
    if (!c) return;
    sel.value = String(c.id);
    S.cart.ticket.customer_id = Number(c.id);
    cid.value = '';
    cidBox.classList.add('hidden');
    toast('Cliente: ' + c.name);
  };
  cid.oninput = () => {
    const q = cid.value.trim();
    const n = normId(q);
    if (!n) { cidBox.innerHTML = ''; cidBox.classList.add('hidden'); return; }
    const hits = S.customers.filter((c) => normId(c.nit || c.rfc).includes(n) ||
      String(c.name).toLowerCase().includes(q.toLowerCase())).slice(0, 8);
    if (!hits.length) { cidBox.innerHTML = '<div class="muted">Sin resultados</div>'; cidBox.classList.remove('hidden'); return; }
    cidBox.innerHTML = hits.map((c) => `<div data-id="${c.id}"><span><b>${esc(c.name)}</b></span>
      <span class="muted">${esc(c.nit || c.rfc || '—')}</span></div>`).join('');
    cidBox.classList.remove('hidden');
  };
  cidBox.onclick = (e) => {
    const d = e.target.closest('[data-id]');
    if (d) pickCustomer(S.customers.find((x) => Number(x.id) === Number(d.dataset.id)));
  };
  // Enter con un NIT/cédula que no existe: alta rápida del cliente desde la venta.
  const nuevoCliente = (nit) => {
    customerModal(null, async (nc) => {
      try {
        const creado = await Store.save('customers', { ...nc, created_at: now() });
        S.customers = await Store.list('customers');
        pintarClientes();
        pickCustomer(creado);
        // el modal se cierra después de este callback: el foco va al código de producto
        setTimeout(() => { const p = $('#pos-search'); if (p) p.focus(); }, 0);
      } catch (e) { toast('No se pudo crear el cliente: ' + e.message, true); }
    }, { nit });
  };
  cid.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const q = cid.value.trim();
      const n = normId(q);
      if (!n) return;
      const exact = S.customers.find((c) => normId(c.nit || c.rfc) === n);
      const first = $('#customer-results div[data-id]');
      // un NIT numérico solo vale por coincidencia exacta; si no existe se crea
      if (exact) pickCustomer(exact);
      else if (first && !/^[0-9]+$/.test(n)) first.click();
      else nuevoCliente(q);
    }
    if (e.key === 'Escape') { cid.value = ''; cidBox.innerHTML = ''; cidBox.classList.add('hidden'); }
  };
  sel.onchange = () => {
    S.cart.ticket.customer_id = sel.value ? Number(sel.value) : null;
    cid.value = ''; cidBox.innerHTML = ''; cidBox.classList.add('hidden');
  };
  $('#pos-comment').oninput = (e) => { S.cart.ticket.comment = e.target.value; };

  $('#btn-scale').onclick = async () => {
    if (Store.mode !== 'server') { toast('La báscula solo está disponible en modo servidor (escritorio)', true); return; }
    try {
      const r = await Store.scale();
      const line = S.cart.lines[S.cart.lines.length - 1];
      if (line) { line.qty = r.weight; }
      drawCart();
      toast('Báscula: ' + r.weight);
    } catch (e) { toast(e.message, true); }
  };

  const inp = $('#pos-search');
  inp.addEventListener('input', () => drawSearch(inp.value));
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const first = $('#search-results div');
      // sin coincidencias (o caja "Sin resultados") → validar y dar de alta
      if (first && first.dataset.id) first.click();
      else altaRapida(inp.value);
      e.preventDefault();
    }
    if (e.key === 'Escape') $('#search-results').classList.add('hidden');
  });

  $('#btn-clear').onclick = () => { if (S.cart.lines.length && confirm('¿Vaciar el ticket actual?')) { S.cart.lines = []; drawCart(); } };
  $('#btn-pendiente').onclick = savePending;
  $('#btn-cotiza').onclick = saveCotizacion;
  $('#btn-cobrar').onclick = cobrar;
  $('#btn-hist').onclick = ticketHistoryModal;

  renderTicketTabs();
  drawCart();
}

function renderTicketTabs() {
  const el = $('#ticket-tabs');
  if (!el) return;
  const tabs = S.openTickets.map((t) => `
    <div class="ticket-tab ${S.cart.ticket.id && Number(S.cart.ticket.id) === Number(t.id) ? 'active' : ''}" data-id="${t.id}">
      Ticket #${t.number}${t.customer_id ? ' · ' + esc((S.customers.find((c) => Number(c.id) === Number(t.customer_id)) || {}).name || '') : ''}
    </div>`).join('');
  el.innerHTML = tabs + `<div class="ticket-tab new" data-id="new">+ Nueva</div>`;
  el.onclick = async (e) => {
    const d = e.target.closest('[data-id]');
    if (!d) return;
    if (d.dataset.id === 'new') { S.cart = { ticket: blankTicket(), lines: [] }; renderVenta(); return; }
    const det = await Store.ticketDetail(Number(d.dataset.id));
    S.cart = { ticket: { ...blankTicket(), ...det.ticket }, lines: det.lines };
    renderVenta();
  };
}

function drawSearch(q) {
  const box = $('#search-results');
  q = (q || '').toLowerCase().trim();
  if (!q) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  const hits = S.products.filter((p) => p.active && (
    String(p.name).toLowerCase().includes(q) ||
    String(p.sku || '').toLowerCase().includes(q) ||
    String(p.barcode || '').includes(q)
  )).slice(0, 8);
  if (!hits.length) { box.innerHTML = '<div class="muted">Sin resultados</div>'; box.classList.remove('hidden'); return; }
  box.innerHTML = hits.map((p) => `<div data-id="${p.id}"><span><b>${esc(p.name)}</b> <span class="muted">${esc(p.sku)}</span></span><span>${money(p.price)} <span class="tag">${p.stock} ${esc(p.unit)}</span></span></div>`).join('');
  box.classList.remove('hidden');
  box.onclick = (e) => {
    const d = e.target.closest('[data-id]');
    if (!d) return;
    addLine(S.products.find((p) => Number(p.id) === Number(d.dataset.id)));
    $('#pos-search').value = '';
    box.classList.add('hidden');
    $('#pos-search').focus();
  };
}

function addLine(p) {
  if (!p) return;
  if ((Number(p.stock) || 0) <= 0) toast('⚠ Sin existencias: ' + p.name, true);
  const exist = S.cart.lines.find((l) => l.product_id === Number(p.id));
  if (exist) exist.qty = round2((Number(exist.qty) || 0) + 1);
  else S.cart.lines.push({
    product_id: Number(p.id), name: p.name, qty: 1, price: Number(p.price) || 0,
    tax_pct: Number(p.tax_pct) || 0, discount_pct: 0,
  });
  drawCart();
}

const normTxt = (s) => String(s == null ? '' : s).toLowerCase().trim();

/* Coincidencia EXACTA por código de barras, SKU o nombre en la dada lista. */
function matchProducto(list, q) {
  const n = normTxt(q);
  if (!n) return null;
  return list.find((p) =>
    (p.barcode && normTxt(p.barcode) === n) ||
    (p.sku && normTxt(p.sku) === n) ||
    normTxt(p.name) === n) || null;
}

/* Consulta la lista vigente (en servidor: la de la BD ahora, no la caché
   de la vista) y devuelve la coincidencia exacta o null. */
async function buscarProducto(q) {
  const list = await Store.list('products');
  S.products = list;
  return matchProducto(list, q);
}

/* Enter sin resultados en la venta: se comprueba que el producto no exista
   (consulta reciente) y, si es así, se abre el modal de alta con el mismo
   formulario de la vista Productos. Si ya existía, se añade al ticket. */
async function altaRapida(q) {
  q = (q || '').trim();
  if (!q) return;
  let hit;
  try { hit = await buscarProducto(q); } catch (e) { toast(e.message, true); return; }
  if (hit) {
    if (!hit.active) { toast('Producto inactivo: ' + hit.name, true); return; }
    addLine(hit);
    toast('Ya estaba creado: ' + hit.name);
    $('#pos-search').value = '';
    $('#pos-search').focus();
    return;
  }
  const esCodigo = /^\d{4,}$/.test(q);
  productModal({
    name: esCodigo ? '' : q, sku: '', barcode: esCodigo ? q : '',
    department_id: null, cost: 0, price: 0,
    tax_pct: Number(S.config.tax_pct || 19), stock: 1, unit: 'pza', min_stock: 0, active: 1,
  }, async (obj) => {
    // segunda validación justo antes de guardar: evita duplicados si otro
    // equipo creó el mismo producto mientras se completaba el modal
    const list = await Store.list('products');
    S.products = list;
    const dup = matchProducto(list, obj.barcode) || matchProducto(list, obj.sku) || matchProducto(list, obj.name);
    if (dup) {
      if (dup.active) addLine(dup);
      toast(dup.active ? 'Ese producto ya existía: ' + dup.name : 'Ese producto existe pero está inactivo: ' + dup.name, !dup.active);
      $('#pos-search').value = '';
      $('#pos-search').focus();
      return;
    }
    const saved = await Store.save('products', obj);
    S.products.push(saved);
    addLine(saved);
    toast('Producto creado y añadido al ticket: ' + saved.name);
    $('#pos-search').value = '';
    $('#pos-search').focus();
  });
}

function drawCart() {
  const wrap = $('#cart-wrap');
  if (!wrap) return;
  if (!S.cart.lines.length) {
    wrap.innerHTML = '<div class="empty">Ticket vacío — escanea un producto para comenzar</div>';
  } else {
    wrap.innerHTML = `<table class="tbl"><thead><tr>
      <th style="width:80px">Cant.</th><th>Producto</th><th class="num">Precio</th>
      <th style="width:70px">Desc%</th><th class="num">Importe</th><th></th></tr></thead><tbody>
      ${S.cart.lines.map((l, i) => {
        const base = (Number(l.qty) || 0) * (Number(l.price) || 0);
        const imp = round2(base * (1 - (Number(l.discount_pct) || 0) / 100));
        return `<tr>
          <td><input class="cart-qty" data-i="${i}" data-f="qty" type="number" step="any" min="0" value="${l.qty}"></td>
          <td>${esc(l.name)}<div class="muted" style="font-size:11px">${money(l.price)} · IVA ${l.tax_pct}%</div></td>
          <td class="num">${money(l.price)}</td>
          <td><input class="cart-disc" data-i="${i}" data-f="discount_pct" type="number" step="any" min="0" max="100" value="${l.discount_pct || 0}"></td>
          <td class="num"><b>${money(imp)}</b></td>
          <td><button class="btn btn-sm btn-bad" data-del="${i}">✕</button></td>
        </tr>`;
      }).join('')}
    </tbody></table>`;
    wrap.oninput = (e) => {
      const t = e.target;
      if (t.dataset.i === undefined || !t.dataset.f) return;
      const l = S.cart.lines[Number(t.dataset.i)];
      let v = Number(t.value);
      if (t.dataset.f === 'qty' && v < 0) v = 0;
      if (t.dataset.f === 'discount_pct') v = Math.min(100, Math.max(0, v));
      l[t.dataset.f] = v;
      drawTotals();
      const row = t.closest('tr');
      if (row) {
        const base = (Number(l.qty) || 0) * (Number(l.price) || 0);
        const imp = round2(base * (1 - (Number(l.discount_pct) || 0) / 100));
        row.children[4].innerHTML = `<b>${money(imp)}</b>`;
      }
    };
    wrap.onclick = (e) => {
      const b = e.target.closest('[data-del]');
      if (!b) return;
      S.cart.lines.splice(Number(b.dataset.del), 1);
      drawCart();
    };
  }
  drawTotals();
}

function drawTotals() {
  const el = $('#totals');
  if (!el) return;
  const t = computeTotals(S.cart.lines);
  el.innerHTML = `
    <div class="line"><span>Artículos</span><b>${S.cart.lines.reduce((s, l) => s + (Number(l.qty) || 0), 0)}</b></div>
    <div class="line"><span>Subtotal</span><span>${money(t.subtotal)}</span></div>
    <div class="line"><span>Descuentos</span><span class="bad">-${money(t.discount)}</span></div>
    <div class="line"><span>IVA ${t.tax_pct}%</span><span>${money(t.tax)}</span></div>
    <div class="grand">${money(t.total)}</div>`;
}

async function savePending() {
  if (!S.cart.lines.length) { toast('No hay artículos', true); return; }
  try {
    const t = { ...S.cart.ticket, status: 'abierto' };
    const r = await Store.saveTicket(t, S.cart.lines);
    S.cart = { ticket: { ...blankTicket(), id: null, number: null }, lines: [] };
    toast('Ticket pendiente guardado (#' + r.ticket.number + ')');
    renderVenta();
  } catch (e) { toast(e.message, true); }
}

async function saveCotizacion() {
  if (!S.cart.lines.length) { toast('No hay artículos', true); return; }
  try {
    const t = computeTotals(S.cart.lines);
    // la cotización no descuenta stock ni toca caja (solo 'cerrado' lo hace)
    const r = await Store.saveTicket({ ...S.cart.ticket, status: 'cotizacion', closed_at: null,
      subtotal: t.subtotal, discount: t.discount, tax: t.tax, total: t.total, paid: 0, change_amt: 0 },
      S.cart.lines);
    S.cart = { ticket: { ...blankTicket(), id: null, number: null }, lines: [] };
    toast('Cotización guardada (#' + r.ticket.number + ')');
    renderVenta();
  } catch (e) { toast(e.message, true); }
}

async function cobrar() {
  if (!S.cart.lines.length) { toast('No hay artículos que cobrar', true); return; }
  await refreshRegisterChip();
  if (!S.register) {
    const opened = await openRegisterModal();
    if (!opened) return;
  }
  const t = computeTotals(S.cart.lines);
  const m = modal(`
    <h3>Cobrar ticket</h3>
    <div class="pay-total">${money(t.total)}</div>
    <div class="pay-methods">
      <button data-m="efectivo" class="sel">💵 Efectivo</button>
      <button data-m="tarjeta">💳 Tarjeta</button>
      <button data-m="credito">📒 Crédito</button>
      <button data-m="otro">🔄 Otro</button>
    </div>
    <div id="pay-cash">
      <label class="fl" id="pay-cash-lbl">Pagó con</label>
      <input id="pay-in" type="number" step="any" min="0" value="${t.total.toFixed(2)}" autofocus>
    </div>
    <div class="change-box"><span id="pay-chg-lbl">Cambio</span><span id="pay-change">${money(0)}</span></div>
    <div class="modal-actions">
      <button class="btn" id="pay-cancel">Cancelar</button>
      <button class="btn btn-ok btn-lg" id="pay-ok">Confirmar cobro</button>
    </div>`);
  let method = 'efectivo';
  const inp = $('#pay-in', m), chg = $('#pay-change', m);
  inp.focus();
  const paidOf = () => (method === 'efectivo' || method === 'credito') ? Number(inp.value || 0) : t.total;
  const calc = () => {
    const paid = paidOf();
    const cred = method === 'credito';
    $('#pay-cash-lbl', m).textContent = cred ? 'Abono inicial (0 = todo a crédito)' : 'Pagó con';
    $('#pay-chg-lbl', m).textContent = cred ? 'Saldo por pagar' : 'Cambio';
    chg.textContent = cred ? money(Math.max(0, round2(t.total - paid))) : money(Math.max(0, round2(paid - t.total)));
  };
  $('.pay-methods', m).onclick = (e) => {
    const b = e.target.closest('[data-m]');
    if (!b) return;
    method = b.dataset.m;
    $$('.pay-methods button', m).forEach((x) => x.classList.toggle('sel', x === b));
    const withCash = method === 'efectivo' || method === 'credito';
    $('#pay-cash', m).classList.toggle('hidden', !withCash);
    if (method === 'credito') inp.value = '0.00';
    else if (method === 'efectivo') inp.value = t.total.toFixed(2);
    calc();
  };
  inp.oninput = calc;
  $('#pay-cancel', m).onclick = closeModal;
  let paying = false;
  const doPay = async () => {
    if (paying) return;
    const paid = paidOf();
    if (method === 'efectivo' && paid < t.total) { toast('El pago es menor al total', true); return; }
    if (method === 'credito') {
      if (!S.cart.ticket.customer_id) { toast('El crédito requiere seleccionar un cliente', true); return; }
      if (paid > t.total) { toast('El abono supera el total', true); return; }
    }
    const tk = {
      ...S.cart.ticket, status: 'cerrado', closed_at: now(),
      register_id: S.register.id, subtotal: t.subtotal, discount: t.discount, tax: t.tax,
      total: t.total, paid: round2(paid),
      change_amt: method === 'credito' ? 0 : round2(Math.max(0, paid - t.total)),
      payment_method: method,
    };
    try {
      paying = true;
      const r = await Store.saveTicket(tk, S.cart.lines);
      S.lastClosed = { ticket: r.ticket, lines: r.lines };
      closeModal();
      afterPayModal(r);
    } catch (e) { paying = false; toast(e.message, true); }
  };
  $('#pay-ok', m).onclick = doPay;
  // Enter confirma el cobro con el método por defecto (Efectivo). Se escucha en
  // document porque el foco puede quedar en el botón "Cobrar (F12)" de la vista.
  const onKey = (e) => {
    if (!document.body.contains(m)) { document.removeEventListener('keydown', onKey); return; }
    if (e.key !== 'Enter' || e.target.closest('#pay-cancel, #pay-ok')) return;
    e.preventDefault();
    doPay();
  };
  document.addEventListener('keydown', onKey);
}

function afterPayModal(r) {
  const m = modal(`
    <h3>✓ Venta cobrada</h3>
    <p class="muted">Ticket #${r.ticket.number} — ${money(r.ticket.total)} (${esc(r.ticket.payment_method)})</p>
    <div class="modal-actions">
      <button class="btn" id="ap-facturar">🧾 Facturar</button>
      <button class="btn" id="ap-print">🖨 Imprimir</button>
      <button class="btn btn-primary" id="ap-new">Nueva venta</button>
    </div>`);
  $('#ap-print', m).onclick = () => printTicket(r.ticket, r.lines);
  // Facturar: se limpia el ticket (igual que "Nueva venta") antes de pasar a
  // Facturación, para que al volver a Venta no quede la venta anterior.
  $('#ap-facturar', m).onclick = () => {
    closeModal();
    S.cart = { ticket: blankTicket(), lines: [] };
    S.lastInvoiceTicket = r.ticket;
    navigate('factura');
  };
  $('#ap-new', m).onclick = () => { closeModal(); S.cart = { ticket: blankTicket(), lines: [] }; renderVenta(); };
  // "Nueva venta" es la opción activa: Enter la ejecuta aunque el foco se pierda.
  $('#ap-new', m).focus();
  m.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.target.closest('button')) { e.preventDefault(); $('#ap-new', m).click(); }
  });
}

async function openRegisterModal() {
  let cashiers = [];
  try { cashiers = (await Store.list('users')).filter((u) => u.active); } catch (e) { /* sin permiso/lista: se usa el usuario actual */ }
  const me = (Store.user && Store.user.id) || null;
  const opts = cashiers.length
    ? cashiers.map((u) => `<option value="${u.id}" ${Number(u.id)===Number(me)?'selected':''}>${esc(u.name || u.username)} (${esc(u.role)})</option>`).join('')
    : `<option value="${me||''}">${esc((Store.user&&Store.user.name)||'Yo')}</option>`;
  const m = modal(`
    <h3>Abrir caja</h3>
    <label class="fl">Nombre de caja</label>
    <input id="reg-open-name" value="Caja 1" placeholder="Ej: Caja 1">
    <label class="fl" style="margin-top:8px">Cajero</label>
    <select id="reg-cashier">${opts}</select>
    <label class="fl" style="margin-top:8px">Fondo inicial (efectivo)</label>
    <input id="reg-open-amt" type="number" step="any" min="0" value="0" autofocus>
    <div class="modal-actions">
      <button class="btn" id="reg-cancel">Cancelar</button>
      <button class="btn btn-primary" id="reg-ok">Abrir caja</button>
    </div>`);
  return new Promise((resolve) => {
    $('#reg-cancel', m).onclick = () => { closeModal(); resolve(false); };
    $('#reg-ok', m).onclick = async () => {
      try {
        const cid = Number($('#reg-cashier', m).value || 0) || null;
        const r = await Store.registerOpen(Number($('#reg-open-amt', m).value || 0), ($('#reg-open-name', m).value || '').trim() || 'Caja 1', cid);
        S.register = r;
        refreshRegisterChip();
        closeModal();
        toast('Caja abierta');
        resolve(true);
      } catch (e) { toast(e.message, true); }
    };
  });
}

/* ---------------- historial, revisión y devolución de tickets ---------------- */
function ticketHistoryModal() {
  const canCancel = ['admin', 'supervisor'].includes((Store.user || {}).role);
  Store.list('tickets').then((all) => {
    const ts = all.sort((a, b) => (b.number || 0) - (a.number || 0)).slice(0, 40);
    const rows = ts.map((t) => `<tr>
      <td>#${t.number}</td><td>${fmtDT(t.closed_at || t.opened_at)}</td>
      <td><span class="tag ${t.status === 'cerrado' ? 'verde' : t.status === 'cancelado' ? 'rojo' : 'ambar'}">${esc(t.status)}</span></td>
      <td>${esc(t.payment_method || '—')}</td>
      <td class="num">${money(t.total)}</td>
      <td class="num">
        <button class="btn btn-sm" data-ver="${t.id}">Ver</button>
        ${t.status === 'cotizacion' ? `<button class="btn btn-sm btn-primary" data-vender="${t.id}">Vender</button>` : ''}
        ${canCancel && t.status === 'cerrado' ? `<button class="btn btn-sm btn-bad" data-cancel="${t.id}">Devolver</button>` : ''}
      </td></tr>`).join('');
    const m = modal(`<h3>Historial de tickets</h3>
      <div class="tbl-wrap" style="max-height:50vh"><table class="tbl">
      <thead><tr><th>Ticket</th><th>Fecha</th><th>Estado</th><th>Pago</th><th class="num">Total</th><th></th></tr></thead>
      <tbody>${rows || '<tr><td colspan="6" class="muted">Sin tickets</td></tr>'}</tbody></table></div>
      <div class="modal-actions"><button class="btn" id="th-close">Cerrar</button></div>`);
    $('#th-close', m).onclick = closeModal;
    m.onclick = async (e) => {
      const v = e.target.closest('[data-ver]');
      const c = e.target.closest('[data-cancel]');
      const ve = e.target.closest('[data-vender]');
      if (v) {
        const det = await Store.ticketDetail(Number(v.dataset.ver));
        showTicketDetail(det, canCancel, ticketHistoryModal);
      }
      if (ve) {
        const det = await Store.ticketDetail(Number(ve.dataset.vender));
        // carga la cotización en el carrito como venta nueva (no reutiliza el id)
        S.cart = { ticket: { ...blankTicket(), ...det.ticket, id: null, number: null,
          status: 'abierto', opened_at: now(), closed_at: null, register_id: S.register ? S.register.id : null,
          paid: 0, change_amt: 0, payment_method: 'efectivo' }, lines: det.lines };
        closeModal();
        renderVenta();
        toast('Cotización #' + det.ticket.number + ' cargada al carrito');
      }
      if (c) {
        if (!confirm('¿Devolver este ticket? Se restaurará el inventario y quedará cancelado.')) return;
        try {
          await Store.put('tickets', { id: Number(c.dataset.cancel), status: 'cancelado' });
          toast('Ticket devuelto — inventario restaurado');
          ticketHistoryModal();
        } catch (err) { toast(err.message, true); }
      }
    };
  }).catch((e) => toast(e.message, true));
}

function showTicketDetail(det, canCancel, back) {
  const t = det.ticket;
  const lines = det.lines || [];
  const cust = S.customers.find((x) => Number(x.id) === Number(t.customer_id));
  const m = modal(`<h3>Ticket #${t.number}</h3>
    <p class="muted">${fmtDT(t.closed_at || t.opened_at)} · ${esc(t.status)} · ${esc(t.payment_method || '')}${cust ? ' · ' + esc(cust.name) : ''}</p>
    <div class="tbl-wrap" style="max-height:40vh"><table class="tbl">
      <thead><tr><th>Cant.</th><th>Producto</th><th class="num">Precio</th><th class="num">Importe</th></tr></thead>
      <tbody>${lines.map((l) => `<tr><td>${l.qty}</td><td>${esc(l.name)}</td><td class="num">${money(l.price)}</td>
        <td class="num">${money((Number(l.qty) || 0) * (Number(l.price) || 0) * (1 - (Number(l.discount_pct) || 0) / 100))}</td></tr>`).join('')
        || '<tr><td colspan="4" class="muted">Sin partidas</td></tr>'}</tbody></table></div>
    <div class="row spread" style="margin-top:10px"><b>Total: ${money(t.total)}</b>
      <span class="muted">IVA ${money(t.tax)} · descuento ${money(t.discount)}</span></div>
    ${t.comment ? `<div class="muted" style="margin-top:8px"><b>Nota de venta:</b> ${esc(t.comment).replace(/\n/g, '<br>')}</div>` : ''}
    <div class="modal-actions">
      <button class="btn" id="td-back">← Volver</button>
      <button class="btn" id="td-print">🖨 Imprimir</button>
      ${canCancel && t.status === 'cerrado' && lines.length ? '<button class="btn btn-bad" id="td-partial">Devolución parcial</button>' : ''}
      ${canCancel && t.status === 'cerrado' ? '<button class="btn btn-bad" id="td-cancel">Devolver ticket</button>' : ''}
    </div>`);
  $('#td-back', m).onclick = back;
  $('#td-print', m).onclick = () => printTicket(t, lines);
  if ($('#td-partial', m)) $('#td-partial', m).onclick = () => partialReturnModal(det, back);
  if ($('#td-cancel', m)) $('#td-cancel', m).onclick = async () => {
    if (!confirm('¿Devolver este ticket? Se restaurará el inventario.')) return;
    try {
      await Store.put('tickets', { id: t.id, status: 'cancelado' });
      closeModal();
      toast('Ticket devuelto — inventario restaurado');
      back();
    } catch (err) { toast(err.message, true); }
  };
}

function partialReturnModal(det, back) {
  const t = det.ticket;
  const lines = det.lines || [];
  const amtOf = (l, q) => round2(q * Number(l.price || 0) * (1 - Number(l.discount_pct || 0) / 100));
  const m = modal(`<h3>Devolución parcial · Ticket #${t.number}</h3>
    <p class="muted">Indica cuánto devolver de cada partida. Se ajustarán el inventario, el total y el pago del ticket.</p>
    <div class="tbl-wrap" style="max-height:40vh"><table class="tbl">
      <thead><tr><th>Producto</th><th class="num">Disponible</th><th style="width:90px">Devolver</th><th class="num">Importe</th></tr></thead>
      <tbody>${lines.map((l, i) => `<tr><td>${esc(l.name)}</td><td class="num">${l.qty}</td>
        <td><input class="rt-qty" data-i="${i}" type="number" min="0" max="${l.qty}" step="any" value="0"></td>
        <td class="num rt-amt" data-i="${i}">${money(0)}</td></tr>`).join('')}</tbody></table></div>
    <label class="fl" style="margin-top:8px">Motivo (opcional)</label>
    <input id="rt-note" placeholder="Ej: producto dañado">
    <div class="row spread" style="margin-top:10px"><b>Total a devolver: <span id="rt-total">${money(0)}</span></b></div>
    <div class="modal-actions">
      <button class="btn" id="rt-cancel">Cancelar</button>
      <button class="btn btn-bad" id="rt-ok">Devolver</button>
    </div>`);
  const upd = () => {
    let sum = 0;
    for (const inp of $$('.rt-qty', m)) {
      const i = Number(inp.dataset.i), l = lines[i];
      let q = Number(inp.value) || 0;
      if (q < 0) q = 0;
      if (q > Number(l.qty)) q = Number(l.qty);
      const a = amtOf(l, q);
      sum += a;
      const cell = $(`.rt-amt[data-i="${i}"]`, m);
      if (cell) cell.textContent = money(a);
    }
    $('#rt-total', m).textContent = money(round2(sum));
  };
  m.oninput = upd;
  $('#rt-cancel', m).onclick = closeModal;
  $('#rt-ok', m).onclick = async () => {
    const items = $$('.rt-qty', m)
      .map((inp) => ({ index: Number(inp.dataset.i), qty: Number(inp.value) || 0 }))
      .filter((x) => x.qty > 0);
    if (!items.length) { toast('Indica una cantidad a devolver', true); return; }
    try {
      const r = await Store.ticketReturn(t.id, items, ($('#rt-note', m).value || '').trim());
      closeModal();
      toast('Devolución parcial: ' + money(r.amount));
      back();
    } catch (e) { toast(e.message, true); }
  };
}

/* ---------------- impresión de ticket ---------------- */
function ticketHtml(ticket, lines, customerName) {
  const cfg = S.config;
  const head = [cfg.business_name || '', cfg.business_address || '', cfg.business_phone || '', (cfg.business_nit || cfg.business_rfc) ? 'NIT: ' + (cfg.business_nit || cfg.business_rfc) : '']
    .filter(Boolean).map((x) => `<div>${esc(x)}</div>`).join('');
  const hdr = cfg.ticket_header ? cfg.ticket_header.split('\n').map((l) => `<div>${esc(l)}</div>`).join('') : '';
  const ftr = cfg.ticket_footer ? cfg.ticket_footer.split('\n').map((l) => `<div>${esc(l)}</div>`).join('') : '';
  const rows = lines.map((l) => {
    const imp = round2((l.qty || 0) * (l.price || 0) * (1 - (l.discount_pct || 0) / 100));
    return `<tr><td>${l.qty}</td><td>${esc(l.name)}</td><td class="r">${money(imp)}</td></tr>`;
  }).join('');
  return `<div class="ticket">
    <div class="tc">${hdr}${head}</div><hr>
    <div class="tc">${fmtDT(ticket.closed_at || ticket.opened_at)} · Ticket #${ticket.number}</div>
    ${customerName ? `<div class="tc">Cliente: ${esc(customerName)}</div>` : ''}
    <hr>
    <table><thead><tr><th>Cant.</th><th>Descripción</th><th class="r">Importe</th></tr></thead>
    <tbody>${rows}</tbody></table><hr>
    <table>
      <tr><td>Subtotal</td><td class="r">${money(ticket.subtotal)}</td></tr>
      <tr><td>Descuento</td><td class="r">-${money(ticket.discount)}</td></tr>
      <tr><td>IVA</td><td class="r">${money(ticket.tax)}</td></tr>
      <tr><td><b>TOTAL</b></td><td class="r"><b>${money(ticket.total)}</b></td></tr>
      <tr><td>Pagó (${esc(ticket.payment_method)})</td><td class="r">${money(ticket.paid)}</td></tr>
      <tr><td>Cambio</td><td class="r">${money(ticket.change_amt)}</td></tr>
    </table>
    ${ticket.comment ? `<div class="tc" style="text-align:left"><b>Nota de venta:</b> ${esc(ticket.comment).replace(/\n/g, '<br>')}</div>` : ''}
    <hr>
    <div class="tc">${ftr || '<div>¡Gracias por su compra!</div>'}</div>
    <div class="tc"><small>Artículos: ${lines.reduce((s, l) => s + (Number(l.qty) || 0), 0)}</small></div>
  </div>`;
}

function printTicket(ticket, lines) {
  const cust = S.customers.find((c) => Number(c.id) === Number(ticket.customer_id));
  $('#print-area').innerHTML = ticketHtml(ticket, lines, cust ? cust.name : '');
  window.print();
}

/* ================================================================
   PRODUCTOS
   ================================================================ */
async function renderProductos() {
  S.products = await Store.list('products');
  S.departments = await Store.list('departments');
  $('#view').innerHTML = `
    <div class="card row spread">
      <input id="prod-q" placeholder="Buscar por nombre, SKU o código…" style="min-width:300px">
      <div class="row" style="gap:6px">
        <button class="btn" id="prod-tpl">⬇ Plantilla CSV</button>
        <button class="btn" id="prod-imp">⬆ Importar CSV</button>
        <button class="btn" id="prod-exp">⬇ Exportar CSV</button>
        <button class="btn btn-primary" id="prod-new">+ Nuevo producto</button>
      </div>
      <input type="file" id="prod-file" accept=".csv,text/csv" style="display:none">
    </div>
    <div class="card"><div class="tbl-wrap"><table class="tbl" id="prod-tbl"></table></div></div>`;
  const draw = () => {
    const q = ($('#prod-q').value || '').toLowerCase();
    const rows = S.products.filter((p) => !q || String(p.name).toLowerCase().includes(q) || String(p.sku).toLowerCase().includes(q) || String(p.barcode).includes(q));
    $('#prod-tbl').innerHTML = `<thead><tr><th>SKU</th><th>Producto</th><th>Categoría</th>
      <th class="num">Precio</th><th class="num">IVA%</th><th class="num">Costo</th>
      <th class="num">Stock</th><th class="num">Mín</th><th>Unidad</th><th></th></tr></thead><tbody>
      ${rows.map((p) => {
        const low = Number(p.stock) <= Number(p.min_stock);
        return `<tr>
          <td>${esc(p.sku)}</td><td>${esc(p.name)}${p.active ? '' : ' <span class="tag rojo">inactivo</span>'}</td>
          <td>${esc(deptName(p.department_id))}</td>
          <td class="num">${money(p.price)}</td><td class="num">${p.tax_pct}</td>
          <td class="num">${money(p.cost)}</td>
          <td class="num ${low ? 'bad' : ''}">${p.stock} ${esc(p.unit)}</td>
          <td class="num">${p.min_stock}</td><td>${esc(p.unit)}</td>
          <td class="num">
            <button class="btn btn-sm" data-edit="${p.id}">✎</button>
            <button class="btn btn-sm btn-bad" data-del="${p.id}">✕</button>
          </td></tr>`;
      }).join('')}</tbody>`;
  };
  $('#prod-q').oninput = draw;
  $('#prod-new').onclick = () => productModal(null, async (p, isNew) => {
    if (isNew) await Store.save('products', p);
    else await Store.put('products', p);
    toast('Producto guardado');
    renderProductos();
  });
  $('#prod-tpl').onclick = () => downloadCsvTemplate('products');
  $('#prod-imp').onclick = () => $('#prod-file').click();
  $('#prod-exp').onclick = () => exportCsv('products');
  $('#prod-file').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; importCsvRows('products', f); };
  $('#prod-tbl').onclick = async (e) => {
    const ed = e.target.closest('[data-edit]'), dl = e.target.closest('[data-del]');
    if (ed) {
      const p = S.products.find((x) => Number(x.id) === Number(ed.dataset.edit));
      productModal(p, async (np, isNew) => {
        await Store.put('products', np);
        toast('Producto actualizado');
        renderProductos();
      });
    }
    if (dl) {
      if (!confirm('¿Eliminar este producto?')) return;
      await Store.del('products', Number(dl.dataset.del));
      toast('Producto eliminado');
      renderProductos();
    }
  };
  draw();
}

function deptName(id) {
  const d = S.departments.find((x) => Number(x.id) === Number(id));
  return d ? d.name : '—';
}

function productModal(p, onSave) {
  const isNew = !p || !p.id;
  p = p || { sku: '', name: '', department_id: null, barcode: '', cost: 0, price: 0, tax_pct: Number(S.config.tax_pct || 19), stock: 0, unit: 'pza', min_stock: 0, active: 1 };
  const m = modal(`
    <h3>${isNew ? 'Nuevo producto' : 'Editar producto'}</h3>
    <div class="grid2">
      <div><label class="fl">Nombre *</label><input id="pm-name" value="${esc(p.name)}"></div>
      <div><label class="fl">SKU / código</label><input id="pm-sku" value="${esc(p.sku)}"></div>
      <div><label class="fl">Código de barras</label><input id="pm-barcode" value="${esc(p.barcode || '')}"></div>
      <div><label class="fl">Categoría</label>
        <select id="pm-dept"><option value="">Sin categoría</option>
          ${S.departments.map((d) => `<option value="${d.id}" ${Number(d.id) === Number(p.department_id) ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}
          <option value="__new">+ Nueva categoría…</option>
        </select></div>
      <div><label class="fl">Costo</label><input id="pm-cost" type="number" step="any" value="${p.cost}"></div>
      <div><label class="fl">Precio de venta</label><input id="pm-price" type="number" step="any" value="${p.price}"></div>
      <div><label class="fl">IVA %</label><input id="pm-tax" type="number" step="any" value="${p.tax_pct}"></div>
      <div><label class="fl">Stock actual</label><input id="pm-stock" type="number" step="any" value="${p.stock}"></div>
      <div><label class="fl">Stock mínimo</label><input id="pm-min" type="number" step="any" value="${p.min_stock}"></div>
      <div><label class="fl">Unidad</label>
        <select id="pm-unit">${['pza', 'kg', 'litro', 'caja', 'm'].map((u) => `<option ${u === p.unit ? 'selected' : ''}>${u}</option>`).join('')}</select></div>
    </div>
    <label class="row" style="margin-top:10px"><input type="checkbox" id="pm-active" ${p.active ? 'checked' : ''}> Producto activo</label>
    <div class="modal-actions">
      <button class="btn" id="pm-cancel">Cancelar</button>
      <button class="btn btn-primary" id="pm-ok">Guardar</button>
    </div>`);
  $('#pm-dept', m).onchange = async (e) => {
    if (e.target.value !== '__new') return;
    const name = prompt('Nombre de la nueva categoría:');
    if (!name) { e.target.value = ''; return; }
    const d = await Store.save('departments', { name, sort: S.departments.length });
    S.departments.push(d);
    e.target.insertAdjacentHTML('beforeend', `<option value="${d.id}" selected>${esc(d.name)}</option>`);
    e.target.value = String(d.id);
  };
  $('#pm-cancel', m).onclick = closeModal;
  $('#pm-ok', m).onclick = () => {
    const name = $('#pm-name', m).value.trim();
    if (!name) { toast('El nombre es obligatorio', true); return; }
    onSave({
      ...p, name, sku: $('#pm-sku', m).value.trim(),
      barcode: $('#pm-barcode', m).value.trim(),
      department_id: $('#pm-dept', m).value && $('#pm-dept', m).value !== '__new' ? Number($('#pm-dept', m).value) : null,
      cost: Number($('#pm-cost', m).value || 0), price: Number($('#pm-price', m).value || 0),
      tax_pct: Number($('#pm-tax', m).value || 0), stock: Number($('#pm-stock', m).value || 0),
      min_stock: Number($('#pm-min', m).value || 0), unit: $('#pm-unit', m).value,
      active: $('#pm-active', m).checked ? 1 : 0,
    }, isNew).then(() => closeModal()).catch((e) => toast(e.message, true));
  };
}

/* ================================================================
   INVENTARIO
   ================================================================ */
async function renderInventario() {
  S.products = await Store.list('products');
  const movs = (await Store.list('inventory_movements')).sort((a, b) => b.id - a.id).slice(0, 150);
  const low = S.products.filter((p) => p.active && Number(p.stock) <= Number(p.min_stock));
  $('#view').innerHTML = `
    <div class="card">
      <h3 style="margin-bottom:10px">Registrar movimiento</h3>
      <div class="grid4">
        <div><label class="fl">Producto</label>
          <select id="mv-prod">${S.products.map((p) => `<option value="${p.id}">${esc(p.name)} (${p.stock} ${esc(p.unit)})</option>`).join('')}</select></div>
        <div><label class="fl">Tipo</label>
          <select id="mv-type"><option value="entrada">Entrada (+)</option><option value="salida">Salida (−)</option><option value="ajuste">Ajuste (fija stock)</option></select></div>
        <div><label class="fl">Cantidad</label><input id="mv-qty" type="number" step="any" value="1"></div>
        <div><label class="fl">Motivo</label><input id="mv-reason" placeholder="Merma, ajuste, conteo…"></div>
      </div>
      <div class="row" style="margin-top:12px">
        <button class="btn btn-primary" id="mv-ok">Registrar movimiento</button>
        ${low.length ? `<span class="tag ambar">⚠ ${low.length} productos bajo mínimo</span>` : ''}
      </div>
    </div>
    ${low.length ? `<div class="card"><h3 style="margin-bottom:8px">Stock bajo mínimo</h3>
      <table class="tbl"><thead><tr><th>Producto</th><th class="num">Stock</th><th class="num">Mínimo</th></tr></thead><tbody>
      ${low.map((p) => `<tr><td>${esc(p.name)}</td><td class="num bad">${p.stock}</td><td class="num">${p.min_stock}</td></tr>`).join('')}
      </tbody></table></div>` : ''}
    ${inventoryReportHtml(S.products)}
    <div class="card"><div class="row spread" style="margin-bottom:8px">
      <h3 style="margin:0">Movimientos recientes</h3>
      <button class="btn" id="mv-exp">⬇ CSV</button></div>
      <div class="tbl-wrap"><table class="tbl">
        <thead><tr><th>Fecha</th><th>Producto</th><th>Tipo</th><th class="num">Cantidad</th><th>Motivo</th></tr></thead>
        <tbody>${movs.map((mv) => `<tr>
          <td>${fmtDT(mv.created_at)}</td>
          <td>${esc(prodName(mv.product_id))}</td>
          <td><span class="tag ${mv.type === 'entrada' ? 'verde' : mv.type === 'salida' ? 'rojo' : 'ambar'}">${esc(mv.type)}</span></td>
          <td class="num">${mv.qty}</td>
          <td>${esc(mv.reason || '')} ${mv.ref ? `<span class="muted">#${esc(mv.ref)}</span>` : ''}</td>
        </tr>`).join('')}</tbody></table></div>
    </div>`;
  $('#mv-ok').onclick = async () => {
    const pid = Number($('#mv-prod').value);
    const type = $('#mv-type').value;
    const qty = Number($('#mv-qty').value || 0);
    const reason = $('#mv-reason').value.trim();
    const prod = S.products.find((x) => Number(x.id) === pid);
    if (!prod || qty < 0) { toast('Datos inválidos', true); return; }
    const before = Number(prod.stock) || 0;
    if (type === 'entrada') prod.stock = round2(before + qty);
    else if (type === 'salida') prod.stock = round2(before - qty);
    else prod.stock = qty;
    try {
      await Store.put('products', { id: prod.id, stock: prod.stock });
      await Store.save('inventory_movements', {
        product_id: pid, type, qty, reason, ref: '', user_id: (Store.user && Store.user.id) || null, created_at: now(),
      });
      toast('Movimiento registrado');
      renderInventario();
    } catch (e) { toast(e.message, true); }
  };
  $('#mv-exp').onclick = () => exportCsv('movements');
}

function prodName(id) {
  const p = S.products.find((x) => Number(x.id) === Number(id));
  return p ? p.name : '—';
}

/// Reporte de inventario valorizado por departamento (pendiente: ClaseReporteInventario)
function inventoryReportHtml(products) {
  const byDept = {};
  for (const p of products) {
    const d = deptName(p.department_id);
    byDept[d] = byDept[d] || { units: 0, cost: 0, sale: 0 };
    const s = Number(p.stock) || 0;
    byDept[d].units += s;
    byDept[d].cost += s * (Number(p.cost) || 0);
    byDept[d].sale += s * (Number(p.price) || 0);
  }
  const rows = Object.entries(byDept).sort((a, b) => b[1].cost - a[1].cost);
  const tot = rows.reduce((t, [, v]) => ({ units: t.units + v.units, cost: t.cost + v.cost, sale: t.sale + v.sale }), { units: 0, cost: 0, sale: 0 });
  const max = Math.max(1, ...rows.map(([, v]) => v.cost));
  return `<div class="card"><h3 style="margin-bottom:8px">Reporte de inventario (valorizado)</h3>
    <table class="tbl"><thead><tr><th>Categoría</th><th class="num">Unidades</th>
      <th class="num">Valor a costo</th><th class="num">Valor a precio</th><th></th></tr></thead>
    <tbody>${rows.length ? rows.map(([d, v]) => `<tr><td>${esc(d)}</td><td class="num">${round2(v.units)}</td>
      <td class="num">${money(v.cost)}</td><td class="num">${money(v.sale)}</td>
      <td style="width:120px"><div class="bar"><i style="width:${Math.round((v.cost / max) * 100)}%"></i></div></td></tr>`).join('')
      : '<tr><td colspan="5" class="muted">Sin productos</td></tr>'}
      <tr><td><b>Total</b></td><td class="num"><b>${round2(tot.units)}</b></td>
        <td class="num"><b>${money(tot.cost)}</b></td><td class="num"><b>${money(tot.sale)}</b></td><td></td></tr>
    </tbody></table></div>`;
}

/* ================================================================
   CLIENTES
   ================================================================ */
async function renderClientes() {
  S.customers = await Store.list('customers');
  const tickets = await Store.list('tickets');
  const pays = await Store.list('customer_payments');
  const saldoOf = (cid) => {
    // saldo = lo que aún falta pagar: (total − abonado en el ticket) + cargos − abonos
    const cargos = tickets.filter((t) => t.status === 'cerrado' && Number(t.customer_id) === Number(cid))
      .reduce((s, t) => s + Math.max(0, (Number(t.total) || 0) - (Number(t.paid) || 0)), 0)
      + pays.filter((p) => Number(p.customer_id) === Number(cid) && p.kind === 'cargo').reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const abonos = pays.filter((p) => Number(p.customer_id) === Number(cid) && p.kind === 'abono').reduce((s, p) => s + (Number(p.amount) || 0), 0);
    return round2(cargos - abonos);
  };
  $('#view').innerHTML = `
    <div class="card row spread">
      <input id="cl-q" placeholder="Buscar cliente…" style="min-width:300px">
      <div class="row" style="gap:6px">
        <button class="btn" id="cl-tpl">⬇ Plantilla CSV</button>
        <button class="btn" id="cl-imp">⬆ Importar CSV</button>
        <button class="btn" id="cl-exp">⬇ Exportar CSV</button>
        <button class="btn btn-primary" id="cl-new">+ Nuevo cliente</button>
      </div>
      <input type="file" id="cl-file" accept=".csv,text/csv" style="display:none">
    </div>
    <div class="card"><div class="tbl-wrap"><table class="tbl" id="cl-tbl"></table></div></div>`;
  const draw = () => {
    const q = ($('#cl-q').value || '').toLowerCase();
    const rows = S.customers.filter((c) => !q || c.name.toLowerCase().includes(q) || String(c.nit || c.rfc || '').toLowerCase().includes(q));
    $('#cl-tbl').innerHTML = `<thead><tr><th>Nombre</th><th>NIT</th><th>Teléfono</th><th class="num">Saldo</th><th></th></tr></thead><tbody>
      ${rows.map((c) => {
        const s = saldoOf(c.id);
        return `<tr><td><b>${esc(c.name)}</b><div class="muted" style="font-size:11px">${esc(c.email || '')}</div></td>
        <td>${esc(c.nit || c.rfc || '—')}</td><td>${esc(c.phone || '—')}</td>
        <td class="num ${s > 0 ? 'warn' : 'ok'}">${money(s)}</td>
        <td class="num">
          <button class="btn btn-sm" data-abonos="${c.id}" title="Abonos">💵</button>
          <button class="btn btn-sm" data-hist="${c.id}" title="Historial">📄</button>
          <button class="btn btn-sm" data-edit="${c.id}">✎</button>
          <button class="btn btn-sm btn-bad" data-del="${c.id}">✕</button>
        </td></tr>`;
      }).join('')}</tbody>`;
  };
  $('#cl-q').oninput = draw;
  $('#cl-tpl').onclick = () => downloadCsvTemplate('customers');
  $('#cl-imp').onclick = () => $('#cl-file').click();
  $('#cl-exp').onclick = () => exportCsv('customers');
  $('#cl-file').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; importCsvRows('customers', f); };
  $('#cl-new').onclick = () => customerModal(null, async (c, isNew) => {
    if (isNew) await Store.save('customers', { ...c, created_at: now() });
    else await Store.put('customers', c);
    toast('Cliente guardado'); renderClientes();
  });
  $('#cl-tbl').onclick = async (e) => {
    const ed = e.target.closest('[data-edit]'), dl = e.target.closest('[data-del]');
    const ab = e.target.closest('[data-abonos]'), hi = e.target.closest('[data-hist]');
    if (ed) {
      const c = S.customers.find((x) => Number(x.id) === Number(ed.dataset.edit));
      customerModal(c, async (nc) => { await Store.put('customers', nc); toast('Cliente actualizado'); renderClientes(); });
    }
    if (dl) {
      if (!confirm('¿Eliminar cliente?')) return;
      await Store.del('customers', Number(dl.dataset.del)); renderClientes();
    }
    if (ab) abonosModal(S.customers.find((x) => Number(x.id) === Number(ab.dataset.abonos)), pays, renderClientes);
    if (hi) historialModal(S.customers.find((x) => Number(x.id) === Number(hi.dataset.hist)), tickets, pays);
  };
  draw();
}

function customerModal(c, onSave, prefill) {
  const isNew = !c;
  c = c || { name: '', nit: '', phone: '', email: '', address: '', credit_limit: 0 };
  if (prefill) c = { ...c, ...prefill };
  const m = modal(`
    <h3>${isNew ? 'Nuevo cliente' : 'Editar cliente'}</h3>
    <div class="grid2">
      <div><label class="fl">Nombre / Razón social *</label><input id="cm-name" value="${esc(c.name)}"></div>
      <div><label class="fl">NIT</label><input id="cm-nit" placeholder="900123456-7" value="${esc(c.nit || c.rfc || '')}"></div>
      <div><label class="fl">Teléfono</label><input id="cm-phone" value="${esc(c.phone || '')}"></div>
      <div><label class="fl">Correo</label><input id="cm-email" value="${esc(c.email || '')}"></div>
      <div><label class="fl">Dirección</label><input id="cm-address" value="${esc(c.address || '')}"></div>
      <div><label class="fl">Límite de crédito</label><input id="cm-limit" type="number" step="any" value="${c.credit_limit || 0}"></div>
    </div>
    <div class="modal-actions">
      <button class="btn" id="cm-cancel">Cancelar</button>
      <button class="btn btn-primary" id="cm-ok">Guardar</button>
    </div>`);
  $('#cm-cancel', m).onclick = closeModal;
  $('#cm-ok', m).onclick = () => {
    const name = $('#cm-name', m).value.trim();
    if (!name) { toast('El nombre es obligatorio', true); return; }
    onSave({ ...c, name, nit: $('#cm-nit', m).value.trim(), phone: $('#cm-phone', m).value.trim(), email: $('#cm-email', m).value.trim(), address: $('#cm-address', m).value.trim(), credit_limit: Number($('#cm-limit', m).value || 0) }, isNew).then(closeModal);
  };
}

function abonosModal(c, pays, after) {
  if (!c) return;
  const mine = pays.filter((p) => Number(p.customer_id) === Number(c.id)).sort((a, b) => b.id - a.id);
  const m = modal(`
    <h3>Abonos — ${esc(c.name)}</h3>
    <div class="tbl-wrap" style="max-height:240px"><table class="tbl">
      <thead><tr><th>Fecha</th><th>Tipo</th><th class="num">Monto</th><th>Nota</th></tr></thead>
      <tbody>${mine.length ? mine.map((p) => `<tr><td>${fmtDT(p.created_at)}</td>
        <td><span class="tag ${p.kind === 'abono' ? 'verde' : 'ambar'}">${esc(p.kind)}</span></td>
        <td class="num">${money(p.amount)}</td><td>${esc(p.note || '')}</td></tr>`).join('')
        : '<tr><td colspan="4" class="muted">Sin movimientos</td></tr>'}</tbody></table></div>
    <div class="grid3" style="margin-top:12px">
      <div><label class="fl">Tipo</label><select id="ab-kind"><option value="abono">Abono (paga)</option><option value="cargo">Cargo extra</option></select></div>
      <div><label class="fl">Monto</label><input id="ab-amount" type="number" step="any" min="0"></div>
      <div><label class="fl">Nota</label><input id="ab-note" placeholder="Referencia"></div>
    </div>
    <div class="modal-actions">
      <button class="btn" id="ab-close">Cerrar</button>
      <button class="btn btn-ok" id="ab-ok">Registrar</button>
    </div>`);
  $('#ab-close', m).onclick = closeModal;
  $('#ab-ok', m).onclick = async () => {
    const amount = Number($('#ab-amount', m).value || 0);
    if (amount <= 0) { toast('Monto inválido', true); return; }
    await Store.save('customer_payments', {
      customer_id: c.id, amount, kind: $('#ab-kind', m).value, note: $('#ab-note', m).value.trim(),
      ticket_id: null, created_at: now(), user_id: (Store.user && Store.user.id) || null,
    });
    toast('Movimiento registrado');
    closeModal();
    if (after) after();
  };
}

function historialModal(c, tickets, pays) {
  if (!c) return;
  const ts = tickets.filter((t) => Number(t.customer_id) === Number(c.id)).sort((a, b) => b.opened_at - a.opened_at);
  modal(`
    <h3>Historial — ${esc(c.name)}</h3>
    <div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>Fecha</th><th>Ticket</th><th>Estado</th><th class="num">Total</th></tr></thead>
      <tbody>${ts.length ? ts.map((t) => `<tr><td>${fmtDT(t.closed_at || t.opened_at)}</td><td>#${t.number}</td>
        <td><span class="tag ${t.status === 'cerrado' ? 'verde' : t.status === 'cancelado' ? 'rojo' : 'ambar'}">${esc(t.status)}</span></td>
        <td class="num">${money(t.total)}</td></tr>`).join('') : '<tr><td colspan="4" class="muted">Sin compras</td></tr>'}</tbody>
    </table></div>
    <div class="modal-actions"><button class="btn" onclick="closeModal()">Cerrar</button></div>`);
}

/* ================================================================
   COMPRAS
   ================================================================ */
async function renderCompras() {
  S.products = await Store.list('products');
  const sups = await Store.list('suppliers');
  const purchases = (await Store.list('purchases')).sort((a, b) => b.id - a.id);
  if (!S.purchase) S.purchase = { supplier_id: null, invoice_ref: '', lines: [] };
  $('#view').innerHTML = `
    <div class="grid2">
      <div class="card">
        <h3 style="margin-bottom:10px">Nueva compra</h3>
        <div class="row">
          <select id="pu-sup"><option value="">Sin proveedor</option>
            ${sups.map((s) => `<option value="${s.id}" ${Number(S.purchase.supplier_id) === Number(s.id) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
          <button class="btn btn-sm" id="pu-newsup">+ Proveedor</button>
          <input id="pu-ref" placeholder="Factura proveedor" value="${esc(S.purchase.invoice_ref || '')}" style="width:180px">
        </div>
        <div class="row" style="margin-top:10px">
          <select id="pu-prod" style="flex:1">${S.products.map((p) => `<option value="${p.id}">${esc(p.name)} (stock ${p.stock})</option>`).join('')}</select>
          <input id="pu-qty" type="number" step="any" value="1" style="width:90px" title="Cantidad">
          <input id="pu-cost" type="number" step="any" placeholder="Costo unit." style="width:120px">
          <button class="btn" id="pu-add">Agregar</button>
        </div>
        <div id="pu-lines" style="margin-top:10px"></div>
        <div class="row spread" style="margin-top:12px">
          <b>Total: <span id="pu-total" class="num">${money(0)}</span></b>
          <button class="btn btn-ok" id="pu-save">Guardar compra (entra a inventario)</button>
        </div>
      </div>
      <div class="card">
        <h3 style="margin-bottom:10px">Proveedores</h3>
        <table class="tbl"><tbody id="pu-suptbl">
          ${sups.map((s) => `<tr><td>${esc(s.name)}<div class="muted" style="font-size:11px">${esc(s.phone || '')} ${esc(s.email || '')}</div></td>
          <td class="num"><button class="btn btn-sm" data-supedit="${s.id}">✎</button>
          <button class="btn btn-sm btn-bad" data-supdel="${s.id}">✕</button></td></tr>`).join('') ||
          '<tr><td class="muted">Sin proveedores</td></tr>'}
        </tbody></table>
        <div class="row spread" style="margin:16px 0 10px">
          <h3 style="margin:0">Historial de compras</h3>
          <button class="btn" id="pu-exp">⬇ CSV</button></div>
        <div class="tbl-wrap" style="max-height:300px"><table class="tbl">
          <thead><tr><th>Fecha</th><th>Proveedor</th><th>Ref</th><th class="num">Total</th></tr></thead>
          <tbody>${purchases.map((p) => `<tr><td>${fmtD(p.created_at)}</td>
            <td>${esc((sups.find((s) => Number(s.id) === Number(p.supplier_id)) || {}).name || '—')}</td>
            <td>${esc(p.invoice_ref || '—')}</td><td class="num">${money(p.total)}</td></tr>`).join('') ||
            '<tr><td colspan="4" class="muted">Sin compras</td></tr>'}</tbody></table></div>
      </div>
    </div>`;

  const drawLines = () => {
    const el = $('#pu-lines');
    if (!S.purchase.lines.length) { el.innerHTML = '<div class="muted">Sin partidas</div>'; }
    else {
      el.innerHTML = `<table class="tbl"><thead><tr><th>Producto</th><th class="num">Cant.</th><th class="num">Costo</th><th class="num">Importe</th><th></th></tr></thead>
        <tbody>${S.purchase.lines.map((l, i) => `<tr><td>${esc(l.name)}</td><td class="num">${l.qty}</td>
        <td class="num">${money(l.cost)}</td><td class="num">${money(l.qty * l.cost)}</td>
        <td><button class="btn btn-sm btn-bad" data-del="${i}">✕</button></td></tr>`).join('')}</tbody></table>`;
      el.querySelector('[data-del]') && (el.onclick = (e) => {
        const b = e.target.closest('[data-del]');
        if (!b) return;
        S.purchase.lines.splice(Number(b.dataset.del), 1);
        drawLines();
      });
    }
    $('#pu-total').textContent = money(S.purchase.lines.reduce((s, l) => s + l.qty * l.cost, 0));
  };
  drawLines();
  $('#pu-exp').onclick = () => exportCsv('purchases');

  $('#pu-sup').onchange = (e) => { S.purchase.supplier_id = e.target.value ? Number(e.target.value) : null; };
  $('#pu-ref').oninput = (e) => { S.purchase.invoice_ref = e.target.value; };
  $('#pu-prod').onchange = (e) => {
    const p = S.products.find((x) => Number(x.id) === Number(e.target.value));
    $('#pu-cost').value = p ? p.cost : '';
  };
  $('#pu-add').onclick = () => {
    const p = S.products.find((x) => Number(x.id) === Number($('#pu-prod').value));
    const qty = Number($('#pu-qty').value || 0);
    const cost = Number($('#pu-cost').value || 0);
    if (!p || qty <= 0) { toast('Cantidad inválida', true); return; }
    S.purchase.lines.push({ product_id: p.id, name: p.name, qty, cost });
    drawLines();
  };
  $('#pu-save').onclick = async () => {
    if (!S.purchase.lines.length) { toast('Agrega partidas', true); return; }
    const total = round2(S.purchase.lines.reduce((s, l) => s + l.qty * l.cost, 0));
    try {
      await Store.savePurchase({ supplier_id: S.purchase.supplier_id, invoice_ref: S.purchase.invoice_ref, total }, S.purchase.lines);
      S.purchase = { supplier_id: null, invoice_ref: '', lines: [] };
      toast('Compra guardada e inventario actualizado');
      renderCompras();
    } catch (e) { toast(e.message, true); }
  };
  $('#pu-newsup').onclick = () => supplierModal(null, async (s, isNew) => {
    if (isNew) await Store.save('suppliers', s); else await Store.put('suppliers', s);
    toast('Proveedor guardado'); renderCompras();
  });
  $('#pu-suptbl').onclick = async (e) => {
    const ed = e.target.closest('[data-supedit]'), dl = e.target.closest('[data-supdel]');
    if (ed) supplierModal(sups.find((s) => Number(s.id) === Number(ed.dataset.supedit)), async (s) => { await Store.put('suppliers', s); renderCompras(); });
    if (dl) { if (!confirm('¿Eliminar proveedor?')) return; await Store.del('suppliers', Number(dl.dataset.supdel)); renderCompras(); }
  };
}

function supplierModal(s, onSave) {
  const isNew = !s;
  s = s || { name: '', contact: '', phone: '', email: '', address: '' };
  const m = modal(`
    <h3>${isNew ? 'Nuevo proveedor' : 'Editar proveedor'}</h3>
    <div class="grid2">
      <div><label class="fl">Nombre *</label><input id="sm-name" value="${esc(s.name)}"></div>
      <div><label class="fl">Contacto</label><input id="sm-contact" value="${esc(s.contact || '')}"></div>
      <div><label class="fl">Teléfono</label><input id="sm-phone" value="${esc(s.phone || '')}"></div>
      <div><label class="fl">Correo</label><input id="sm-email" value="${esc(s.email || '')}"></div>
    </div>
    <label class="fl" style="margin-top:8px">Dirección</label><input id="sm-address" style="width:100%" value="${esc(s.address || '')}">
    <div class="modal-actions">
      <button class="btn" id="sm-cancel">Cancelar</button>
      <button class="btn btn-primary" id="sm-ok">Guardar</button>
    </div>`);
  $('#sm-cancel', m).onclick = closeModal;
  $('#sm-ok', m).onclick = () => {
    const name = $('#sm-name', m).value.trim();
    if (!name) { toast('Nombre obligatorio', true); return; }
    onSave({ ...s, name, contact: $('#sm-contact', m).value.trim(), phone: $('#sm-phone', m).value.trim(), email: $('#sm-email', m).value.trim(), address: $('#sm-address', m).value.trim() }, isNew).then(closeModal);
  };
}

/* ================================================================
   CAJA
   ================================================================ */
async function renderCaja() {
  await refreshRegisterChip();
  const regs = (await Store.list('registers')).sort((a, b) => b.id - a.id);
  let users = [];
  try { users = (await Store.list('users')).filter((u) => u.active); } catch (e) { users = []; }
  const uname = (id) => { const u = users.find((x) => Number(x.id) === Number(id)); return u ? (u.name || u.username) : (id ? `#${id}` : '—'); };
  const today = await Store.reportSales(dayStart(), dayEnd());
  // local devuelve {ticket, lines} y servidor filas planas: normalizar
  const tickets = (today.tickets || []).map((x) => x.ticket || x);

  if (!S.register) {
    const me = (Store.user && Store.user.id) || null;
    const opts = users.length
      ? users.map((u) => `<option value="${u.id}" ${Number(u.id)===Number(me)?'selected':''}>${esc(u.name || u.username)} (${esc(u.role)})</option>`).join('')
      : `<option value="${me||''}">${esc((Store.user&&Store.user.name)||'Yo')}</option>`;
    $('#view').innerHTML = `
      <div class="card" style="max-width:460px">
        <h3 style="margin-bottom:10px">Abrir caja</h3>
        <label class="fl">Nombre de caja</label>
        <input id="cz-name" value="Caja 1" placeholder="Ej: Caja 1">
        <label class="fl" style="margin-top:8px">Cajero asignado</label>
        <select id="cz-cashier">${opts}</select>
        <label class="fl" style="margin-top:8px">Fondo inicial (efectivo)</label>
        <input id="cz-open" type="number" step="any" value="0">
        <button class="btn btn-primary btn-block" id="cz-open-btn" style="margin-top:12px">Abrir caja</button>
      </div>
      <div class="card"><h3 style="margin-bottom:8px">Historial de cortes</h3>${registersTable(regs, uname)}</div>`;
    $('#cz-open-btn').onclick = async () => {
      try {
        const cid = Number($('#cz-cashier').value || 0) || null;
        await Store.registerOpen(Number($('#cz-open').value || 0), ($('#cz-name').value || '').trim() || 'Caja 1', cid);
        toast('Caja abierta');
        await refreshRegisterChip();
        renderCaja();
      } catch (e) { toast(e.message, true); }
    };
    return;
  }

  const reg = S.register;
  // usar resumen del servidor/modo local para consistencia
  let summary;
  try { summary = (await Store.registerSummary(reg.id)).summary; } catch (e) { summary = null; }
  const mine = tickets.filter((t) => Number(t.register_id) === Number(reg.id));
  const byMethod = (m) => mine.filter((t) => t.payment_method === m).reduce((s, t) => s + Number(t.total || 0), 0);
  const efectivoT = summary ? summary.efectivo_tickets : byMethod('efectivo');
  const tarjeta = summary ? summary.tarjeta : byMethod('tarjeta');
  const otro = summary ? summary.otro : byMethod('otro');
  const credito = summary ? summary.credito : mine.filter((t) => t.payment_method === 'credito').reduce((s, t) => s + Number(t.total || 0), 0);
  const abonosCred = summary ? summary.abonos_credito : mine.filter((t) => t.payment_method === 'credito').reduce((s, t) => s + Number(t.paid || 0), 0);
  const ventasDia = summary ? summary.ventas_dia : round2(efectivoT + tarjeta + otro + credito);
  const efectivo = summary ? summary.efectivo_en_caja : round2(efectivoT + abonosCred);
  const expected = summary ? summary.expected_cash : round2(Number(reg.opening_amount || 0) + efectivo);

  $('#view').innerHTML = `
    <div class="grid4">
      <div class="stat"><div class="k">Apertura (${esc(reg.name || 'Caja')})</div><div class="v">${money(reg.opening_amount)}</div><div class="muted">${fmtDT(reg.opened_at)} · cajero: ${esc(uname(reg.cashier_id || reg.user_id))}</div></div>
      <div class="stat"><div class="k">Tickets</div><div class="v">${summary ? summary.tickets : mine.length}</div><div class="muted">de esta caja</div></div>
      <div class="stat"><div class="k">Ventas del día</div><div class="v">${money(ventasDia)}</div>
        <div class="muted">ef. ${money(efectivoT)} · tc. ${money(tarjeta)} · otro ${money(otro)} · cr. ${money(credito)}</div></div>
      <div class="stat"><div class="k">Efectivo esperado</div><div class="v ok">${money(expected)}</div><div class="muted">fondo + efectivo (+ abonos a crédito)</div></div>
    </div>
    <div class="card row" style="margin-top:14px">
      <button class="btn btn-ok btn-lg" id="cz-close">Realizar corte de caja</button>
      <button class="btn" id="cz-reload">Actualizar</button>
      <span class="muted">El corte compara el efectivo contado contra lo esperado. Cierra: ${esc((Store.user&&Store.user.name)||'usuario actual')}.</span>
    </div>
    <div class="card"><h3 style="margin-bottom:8px">Ventas de hoy</h3>
      <div class="tbl-wrap"><table class="tbl">
        <thead><tr><th>Hora</th><th>Ticket</th><th>Cliente</th><th>Método</th><th class="num">Total</th></tr></thead>
        <tbody>${mine.length ? mine.map((t) => `<tr><td>${fmtDT(t.closed_at)}</td><td>#${t.number}</td>
          <td>${esc((S.customers.find((c) => Number(c.id) === Number(t.customer_id)) || {}).name || 'General')}</td>
          <td>${esc(t.payment_method)}</td><td class="num">${money(t.total)}</td></tr>`).join('')
          : '<tr><td colspan="5" class="muted">Sin ventas hoy</td></tr>'}</tbody></table></div>
    </div>
    <div class="card"><h3 style="margin-bottom:8px">Historial de cortes</h3>${registersTable(regs, uname)}</div>`;

  $('#cz-reload').onclick = renderCaja;
  $('#cz-close').onclick = async () => {
    const m = modal(`
      <h3>Corte de caja</h3>
      <div class="grid2">
        <div class="stat"><div class="k">Efectivo esperado</div><div class="v">${money(expected)}</div></div>
        <div><label class="fl">Efectivo contado</label><input id="cz-counted" type="number" step="any" value="${expected.toFixed(2)}">
          <div class="change-box" style="margin-top:8px"><span>Diferencia</span><span id="cz-diff">${money(0)}</span></div></div>
      </div>
      <label class="fl" style="margin-top:10px">Notas</label><textarea id="cz-notes" placeholder="Faltante/sobrante, incidencias…"></textarea>
      <div class="modal-actions">
        <button class="btn" id="czx-cancel">Cancelar</button>
        <button class="btn btn-ok" id="czx-ok">Cerrar caja</button>
      </div>`);
    const calc = () => {
      const d = round2(Number($('#cz-counted', m).value || 0) - expected);
      $('#cz-diff', m).textContent = money(d);
      $('#cz-diff', m).className = d < 0 ? 'bad' : d > 0 ? 'warn' : 'ok';
    };
    $('#cz-counted', m).oninput = calc;
    $('#czx-cancel', m).onclick = closeModal;
    $('#czx-ok', m).onclick = async () => {
      try {
        await Store.registerClose(reg.id, Number($('#cz-counted', m).value || 0), $('#cz-notes', m).value.trim());
        S.register = null;
        closeModal();
        toast('Caja cerrada');
        await refreshRegisterChip();
        renderCaja();
      } catch (e) { toast(e.message, true); }
    };
  };
}

function registersTable(regs, uname) {
  const nameOf = uname || ((id) => (id ? `#${id}` : '—'));
  return `<div class="tbl-wrap"><table class="tbl">
    <thead><tr><th>Caja</th><th>Cajero</th><th>Apertura</th><th>Cierre</th><th class="num">Fondo</th><th class="num">Esperado</th><th class="num">Contado</th><th class="num">Diferencia</th></tr></thead>
    <tbody>${regs.length ? regs.map((r) => {
      const diff = r.counted_cash != null && r.expected_cash != null ? round2(r.counted_cash - r.expected_cash) : null;
      const who = nameOf(r.cashier_id || r.user_id);
      const closed = r.closed_at ? `${fmtDT(r.closed_at)}${r.closed_by ? ' · ' + esc(nameOf(r.closed_by)) : ''}` : '<span class="tag">abierto</span>';
      return `<tr><td>${esc(r.name || 'Caja')}</td><td>${esc(who)}</td><td>${fmtDT(r.opened_at)}</td><td>${closed}</td>
        <td class="num">${money(r.opening_amount)}</td><td class="num">${r.expected_cash != null ? money(r.expected_cash) : '—'}</td>
        <td class="num">${r.counted_cash != null ? money(r.counted_cash) : '—'}</td>
        <td class="num ${diff === null ? '' : diff < 0 ? 'bad' : diff > 0 ? 'warn' : 'ok'}">${diff === null ? '—' : money(diff)}</td></tr>`;
    }).join('') : '<tr><td colspan="8" class="muted">Sin cortes</td></tr>'}</tbody></table></div>`;
}

/* ================================================================
   REPORTES
   ================================================================ */
async function renderReportes() {
  S.products = await Store.list('products');
  S.departments = await Store.list('departments');
  const from = dayStart(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const to = dayEnd();
  $('#view').innerHTML = `
    <div class="card row">
      <div><label class="fl">Del</label><input type="date" id="rp-from" value="${toDateInput(from)}"></div>
      <div><label class="fl">Al</label><input type="date" id="rp-to" value="${toDateInput(to)}"></div>
      <button class="btn btn-primary" id="rp-go">Generar reporte</button>
      <span class="muted">Atajo: reporte del día = mismo rango de fechas.</span>
    </div>
    <div id="rp-out"></div>`;
  $('#rp-go').onclick = () => runReport(dayStart(new Date($('#rp-from').value + 'T00:00:00')), dayEnd(new Date($('#rp-to').value + 'T00:00:00')));
  await runReport(from, to);
}

async function runReport(from, to) {
  const out = $('#rp-out');
  out.innerHTML = '<div class="empty">Calculando…</div>';
  const { tickets } = await Store.reportSales(from, to);
  let total = 0, util = 0, items = 0;
  const byDay = {}, byProd = {}, byDept = {};
  for (const { ticket, lines } of tickets) {
    total += Number(ticket.total) || 0;
    const day = new Date(ticket.closed_at).toLocaleDateString('es-CO');
    byDay[day] = byDay[day] || { n: 0, t: 0 };
    byDay[day].n++; byDay[day].t += Number(ticket.total) || 0;
    for (const l of lines) {
      items += Number(l.qty) || 0;
      const p = S.products.find((x) => Number(x.id) === Number(l.product_id));
      const base = (Number(l.qty) || 0) * (Number(l.price) || 0) * (1 - (Number(l.discount_pct) || 0) / 100);
      // shortcut: utilidad estimada descontando IVA del precio; no considera costos variables
      util += base / (1 + (Number(l.tax_pct) || 19) / 100) - (Number(l.qty) || 0) * (Number(p && p.cost) || 0);
      const pk = l.product_id || l.name;
      byProd[pk] = byProd[pk] || { name: l.name, qty: 0, total: 0 };
      byProd[pk].qty += Number(l.qty) || 0;
      byProd[pk].total += base;
      const dept = p ? deptName(p.department_id) : '—';
      byDept[dept] = (byDept[dept] || 0) + base;
    }
  }
  const days = Object.entries(byDay).sort((a, b) => a[0].localeCompare(b[0]));
  const maxDay = Math.max(1, ...days.map((d) => d[1].t));
  const prods = Object.values(byProd).sort((a, b) => b.total - a.total).slice(0, 10);
  const maxProd = Math.max(1, ...prods.map((p) => p.total));
  const deptArr = Object.entries(byDept).sort((a, b) => b[1] - a[1]);
  const maxDept = Math.max(1, ...deptArr.map((d) => d[1]));
  const valueInv = S.products.reduce((s, p) => s + (Number(p.stock) || 0) * (Number(p.cost) || 0), 0);
  const saleInv = S.products.reduce((s, p) => s + (Number(p.stock) || 0) * (Number(p.price) || 0), 0);

  out.innerHTML = `
    <div class="grid4" style="margin-bottom:16px">
      <div class="stat"><div class="k">Ventas totales</div><div class="v">${money(total)}</div></div>
      <div class="stat"><div class="k">Tickets</div><div class="v">${tickets.length}</div>
        <div class="muted">promedio ${money(tickets.length ? total / tickets.length : 0)}</div></div>
      <div class="stat"><div class="k">Utilidad estimada</div><div class="v ${util >= 0 ? 'ok' : 'bad'}">${money(util)}</div></div>
      <div class="stat"><div class="k">Artículos vendidos</div><div class="v">${items}</div>
        <div class="muted">inventario: ${money(valueInv)} costo / ${money(saleInv)} venta</div></div>
    </div>
    <div class="grid2">
      <div class="card"><h3 style="margin-bottom:8px">Ventas por día</h3>
        <table class="tbl"><thead><tr><th>Día</th><th class="num">Tickets</th><th class="num">Total</th><th></th></tr></thead>
        <tbody>${days.length ? days.map(([d, v]) => `<tr><td>${d}</td><td class="num">${v.n}</td>
          <td class="num">${money(v.t)}</td>
          <td style="width:120px"><div class="bar"><i style="width:${Math.round((v.t / maxDay) * 100)}%"></i></div></td></tr>`).join('')
          : '<tr><td colspan="4" class="muted">Sin ventas en el rango</td></tr>'}</tbody></table></div>
      <div class="card"><h3 style="margin-bottom:8px">Productos más vendidos</h3>
        <table class="tbl"><thead><tr><th>Producto</th><th class="num">Cant.</th><th class="num">Total</th><th></th></tr></thead>
        <tbody>${prods.length ? prods.map((p) => `<tr><td>${esc(p.name)}</td><td class="num">${p.qty}</td>
          <td class="num">${money(p.total)}</td>
          <td style="width:120px"><div class="bar"><i style="width:${Math.round((p.total / maxProd) * 100)}%"></i></div></td></tr>`).join('')
          : '<tr><td colspan="4" class="muted">Sin datos</td></tr>'}</tbody></table></div>
    </div>
    <div class="card"><h3 style="margin-bottom:8px">Ventas por categoría</h3>
      <table class="tbl"><thead><tr><th>Categoría</th><th class="num">Total</th><th class="num">Participación</th></tr></thead>
      <tbody>${deptArr.length ? deptArr.map(([d, v]) => `<tr><td>${esc(d)}</td><td class="num">${money(v)}</td>
        <td class="num">${total ? Math.round((v / total) * 100) : 0}%</td></tr>`).join('')
        : '<tr><td colspan="3" class="muted">Sin datos</td></tr>'}</tbody></table></div>`;
}

/* ================================================================
   FACTURACIÓN (simulador de factura electrónica — no timbrado, no fiscal)
   ================================================================ */
function uuid4() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function buildFacturaXml(ticket, lines, nit, razon, tipoOp, regimen) {
  const r2 = (n) => Number(n || 0).toFixed(2);
  const r4 = (n) => Number(n || 0).toFixed(4);
  const cfg = S.config;
  const base = lines.map((l) => {
    const pct = Number(l.tax_pct) || 19;
    const tax = 1 + pct / 100;
    const importe = (Number(l.qty) || 0) * (Number(l.price) || 0) * (1 - (Number(l.discount_pct) || 0) / 100) / tax;
    return { l, pct, importe, imp: importe * pct / 100 };
  });
  const sub = base.reduce((s, x) => s + x.importe, 0);
  const iva = base.reduce((s, x) => s + x.imp, 0);
  const cufe = uuid4();
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<FacturaElectronica version="1.0" fecha="${new Date(ticket.closed_at || now()).toISOString().slice(0, 19)}"
 folio="${ticket.number}" serie="MP" moneda="COP" subtotal="${r2(sub)}" total="${r2(sub + iva)}">
 <!-- SIMULACIÓN: documento de muestra generado por MultiPoint, NO timbrado ante la DIAN -->
 <Emisor nit="${esc(cfg.business_nit || cfg.business_rfc || '900000000-1')}" nombre="${esc(cfg.business_name || 'Mi Negocio')}" regimen="${esc(cfg.business_regimen || 'Régimen Común')}"/>
 <Receptor nit="${esc(nit || '900000000-1')}" nombre="${esc(razon || 'Consumidor final')}" tipoOperacion="${esc(tipoOp)}" regimen="${esc(regimen)}"/>
 <Detalles>
${base.map((x) => `  <Detalle codigo="${esc(x.l.product_id || '')}" descripcion="${esc(x.l.name)}" cantidad="${r4(x.l.qty)}" unidad="${esc(x.l.unit || 'UND')}" valorUnitario="${r4(x.importe / (Number(x.l.qty) || 1))}" importe="${r2(x.importe)}">
   <Impuesto tipo="IVA" tasa="${r4(x.pct / 100)}" importe="${r2(x.imp)}"/>
  </Detalle>`).join('\n')}
 </Detalles>
 <Totales subtotal="${r2(sub)}" iva="${r2(iva)}" total="${r2(sub + iva)}"/>
 <CUFE>${cufe}</CUFE>
</FacturaElectronica>`;
  return { xml, cufe };
}

async function renderFactura() {
  const data = await Store.reportSales(now() - 90 * 864e5, now());
  const tickets = (data.tickets || []).sort((a, b) => b.ticket.closed_at - a.ticket.closed_at);
  const invoices = (await Store.list('invoices')).sort((a, b) => b.id - a.id);
  S.customers = await Store.list('customers');
  const def = S.lastInvoiceTicket || (tickets[0] && tickets[0].ticket);
  $('#view').innerHTML = `
    <div class="grid2">
      <div class="card">
        <h3 style="margin-bottom:10px">Simulador de factura electrónica (DIAN)</h3>
        <p class="muted" style="margin-bottom:10px">Genera un XML de muestra <b>sin timbrado</b>: no tiene validez ante la DIAN.</p>
        <label class="fl">Ticket a facturar</label>
        <select id="fa-ticket">${tickets.map(({ ticket }) => `<option value="${ticket.id}" ${def && Number(def.id) === Number(ticket.id) ? 'selected' : ''}>#${ticket.number} · ${fmtDT(ticket.closed_at)} · ${money(ticket.total)}</option>`).join('') || '<option value="">Sin tickets cerrados</option>'}</select>
        <div class="grid2" style="margin-top:10px">
          <div><label class="fl">NIT del cliente</label><input id="fa-nit" placeholder="900123456-7" value="${esc((S.customers.find((c) => Number(c.id) === Number(def && def.customer_id)) || {}).nit || (S.customers.find((c) => Number(c.id) === Number(def && def.customer_id)) || {}).rfc || '')}"></div>
          <div><label class="fl">Razón social</label><input id="fa-razon" value="${esc((S.customers.find((c) => Number(c.id) === Number(def && def.customer_id)) || {}).name || '')}"></div>
          <div><label class="fl">Tipo de operación</label>
            <select id="fa-op">
              <option value="01">01 — Venta</option>
              <option value="02">02 — Devolución</option>
              <option value="11">11 — Factura de venta</option>
              <option value="12">12 — Orden de compra</option>
              <option value="13">13 — Prestación de servicios</option>
            </select></div>
          <div><label class="fl">Régimen del receptor</label>
            <select id="fa-reg">
              <option>Régimen Común</option>
              <option>Régimen Simplificado del IVA</option>
              <option>Régimen Simple de Tributación</option>
              <option>No responsable de IVA</option>
            </select></div>
        </div>
        <button class="btn btn-primary btn-block" id="fa-go" style="margin-top:12px">🧾 Generar factura (simulación)</button>
        <div id="fa-result" style="margin-top:12px"></div>
      </div>
      <div class="card">
        <div class="row spread" style="margin-bottom:8px">
          <h3 style="margin:0">Facturas emitidas</h3>
          <button class="btn" id="fa-exp">⬇ CSV</button></div>
        <div class="tbl-wrap"><table class="tbl">
          <thead><tr><th>Fecha</th><th>CUFE</th><th>Cliente</th><th class="num">Total</th><th></th></tr></thead>
          <tbody>${invoices.length ? invoices.map((f) => `<tr><td>${fmtDT(f.created_at)}</td>
            <td class="muted" style="font-size:11px">${esc(String(f.cufe || f.uuid || '').slice(0, 13))}…</td>
            <td>${esc(f.razon_social)}</td><td class="num">${money(f.total)}</td>
            <td class="num"><button class="btn btn-sm btn-primary" data-fpdf="${f.id}" title="Ver en PDF">📄 PDF</button>
              <button class="btn btn-sm" data-fxml="${f.id}">XML</button></td></tr>`).join('')
            : '<tr><td colspan="5" class="muted">Sin facturas</td></tr>'}</tbody></table></div>
        <p class="muted" style="margin-top:8px;font-size:12px">📄 PDF abre la factura para verla, imprimirla o guardarla como PDF (en el diálogo de impresión elige “Guardar como PDF”).</p>
      </div>
    </div>`;

  $('#fa-go').onclick = async () => {
    const tid = Number($('#fa-ticket').value);
    const sel = tickets.find(({ ticket }) => Number(ticket.id) === tid);
    if (!sel) { toast('Selecciona un ticket', true); return; }
    const { xml, cufe } = buildFacturaXml(sel.ticket, sel.lines, $('#fa-nit').value.trim(), $('#fa-razon').value.trim(), $('#fa-op').value, $('#fa-reg').value);
    try {
      const inv = await Store.save('invoices', {
        ticket_id: sel.ticket.id, cufe, nit_cliente: $('#fa-nit').value.trim(), razon_social: $('#fa-razon').value.trim(),
        tipo_operacion: $('#fa-op').value, regimen: $('#fa-reg').value, total: sel.ticket.total, xml, created_at: now(),
      });
      $('#fa-result').innerHTML = `
        <div class="tag ambar">SIMULACIÓN — no fiscal</div>
        <p class="muted">Factura #${inv.id} generada con CUFE ${esc(cufe)}</p>
        <div class="row"><button class="btn" id="fa-print">🖨 Imprimir</button>
        <button class="btn" id="fa-dl">⬇ Descargar XML</button></div>
        <pre style="max-height:240px;overflow:auto;background:#f8fafc;padding:10px;border-radius:8px;font-size:11px;margin-top:8px">${esc(xml)}</pre>`;
      $('#fa-print').onclick = () => {
        $('#print-area').innerHTML = invoiceHtml(sel.ticket, sel.lines, cufe, xml);
        window.print();
      };
      $('#fa-dl').onclick = () => downloadText(`factura_${sel.ticket.number}.xml`, xml, 'application/xml');
      toast('Factura simulada generada');
      renderFactura();
    } catch (e) { toast(e.message, true); }
  };
  $('#fa-exp').onclick = () => exportCsv('invoices');
  $('.tbl tbody').onclick = (e) => {
    const x = e.target.closest('[data-fxml]');
    const p = e.target.closest('[data-fpdf]');
    if (x) {
      const f = invoices.find((i) => Number(i.id) === Number(x.dataset.fxml));
      if (f) $('#fa-result').innerHTML = `<pre style="max-height:340px;overflow:auto;background:#f8fafc;padding:10px;border-radius:8px;font-size:11px">${esc(f.xml)}</pre>`;
      return;
    }
    if (p) invoicePdfModal(invoices.find((i) => Number(i.id) === Number(p.dataset.fpdf)));
  };
}

/* factura ya emitida: vista previa para imprimir o guardar como PDF */
async function invoicePdfModal(f) {
  if (!f) return;
  let det;
  try { det = await Store.ticketDetail(f.ticket_id); } catch (e) { toast('No se pudo cargar el ticket: ' + e.message, true); return; }
  const html = invoiceHtml(det.ticket, det.lines, f.cufe || f.uuid || '', f.xml || '');
  const m = modal(`
    <h3>Factura · ${fmtDT(f.created_at)}</h3>
    <p class="muted" style="font-size:12px">Vista previa. Al imprimir puedes elegir “Guardar como PDF” o “Microsoft Print to PDF”.</p>
    <div style="max-height:55vh;overflow:auto;background:#fff;padding:8px;border:1px solid #e2e8f0;border-radius:8px">${html}</div>
    <div class="modal-actions">
      <button class="btn" id="ipx-close">Cerrar</button>
      <button class="btn" id="ipx-xml">⬇ XML</button>
      <button class="btn btn-primary" id="ipx-print">🖨 Imprimir / Guardar PDF</button>
    </div>`);
  $('#ipx-close', m).onclick = closeModal;
  if (f.xml) $('#ipx-xml', m).onclick = () => downloadText(`factura_${det.ticket.number}.xml`, f.xml, 'application/xml');
  $('#ipx-print', m).onclick = () => { closeModal(); $('#print-area').innerHTML = html; window.print(); };
}

function invoiceHtml(ticket, lines, cufe, xml) {
  const cfg = S.config;
  const rows = lines.map((l) => `<tr><td>${l.qty}</td><td>${esc(l.name)}</td>
    <td class="r">${money((Number(l.qty) * Number(l.price)) * (1 - (Number(l.discount_pct) || 0) / 100))}</td></tr>`).join('');
  return `<div class="ticket" style="width:150mm">
    <div class="tc"><b>${esc(cfg.business_name || '')} — FACTURA ELECTRÓNICA (SIMULACIÓN)</b></div>
    <div class="tc">NIT: ${esc(cfg.business_nit || cfg.business_rfc || '')} · ${esc(cfg.business_address || '')}</div>
    <div class="tc">NO TIMBRADA ANTE LA DIAN · SIN VALOR FISCAL</div><hr>
    <div>CUFE: <small>${esc(cufe)}</small></div>
    <div>Ticket #${ticket.number} · ${fmtDT(ticket.closed_at || now())}</div><hr>
    <table><thead><tr><th>Cant.</th><th>Descripción</th><th class="r">Importe</th></tr></thead><tbody>${rows}</tbody></table><hr>
    <table>
      <tr><td>Subtotal</td><td class="r">${money(ticket.subtotal)}</td></tr>
      <tr><td>IVA</td><td class="r">${money(ticket.tax)}</td></tr>
      <tr><td><b>TOTAL</b></td><td class="r"><b>${money(ticket.total)}</b></td></tr>
    </table><hr>
    <div class="tc"><small>Documento generado por MultiPoint — simulador (no fiscal)</small></div>
  </div>`;
}

function downloadText(name, text, mime) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: mime || 'text/plain' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  toast('Descarga guardada');
}

/* ================================================================
   IMPORTACIÓN MASIVA POR CSV (plantilla + lectura con validación)
   ================================================================ */
const CSV_TPL = {
  products: {
    file: 'plantilla_productos.csv',
    cols: ['nombre', 'sku', 'departamento', 'codigo_barras', 'costo', 'precio', 'iva', 'stock', 'unidad', 'minimo'],
    ex: ['Arroz Diana 500g', 'ARR001', 'Granos', '7701234567890', '1600', '2200', '19', '24', 'pza', '5'],
    al: {
      nombre: ['nombre', 'name', 'producto'],
      sku: ['sku', 'codigo', 'code', 'referencia'],
      departamento: ['departamento', 'depto', 'seccion', 'department'],
      codigo_barras: ['codigo_barras', 'barras', 'barcode', 'ean'],
      costo: ['costo', 'cost'],
      precio: ['precio', 'price', 'valor', 'valor_unitario'],
      iva: ['iva', 'impuesto', 'tax_pct', 'iva_pct'],
      stock: ['stock', 'existencia', 'cantidad'],
      unidad: ['unidad', 'unit', 'um'],
      minimo: ['minimo', 'min_stock', 'stock_minimo'],
    },
  },
  customers: {
    file: 'plantilla_clientes.csv',
    cols: ['nombre', 'nit', 'telefono', 'email', 'direccion', 'limite_credito'],
    ex: ['Comercial El Rosario', '900123456-7', '3005551214', 'contacto@elrosario.co', 'Cra 7 # 12-34', '500000'],
    al: {
      nombre: ['nombre', 'name', 'razon_social', 'cliente'],
      nit: ['nit', 'documento', 'cc', 'identificacion'],
      telefono: ['telefono', 'tel', 'phone', 'celular'],
      email: ['email', 'correo', 'mail'],
      direccion: ['direccion', 'direccion_domicilio', 'address'],
      limite_credito: ['limite_credito', 'credito', 'limite', 'credit_limit'],
    },
  },
};

function downloadCsvTemplate(kind) {
  const t = CSV_TPL[kind];
  const txt = '\uFEFF' + t.cols.join(';') + '\n' + t.ex.join(';') + '\n';
  downloadText(t.file, txt, 'text/csv;charset=utf-8');
}

function parseCsv(text) {
  text = String(text || '').replace(/^\uFEFF/, '');
  const delim = (text.split(/\r?\n/)[0] || '').includes(';') ? ';' : ',';
  const rows = [];
  let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (c !== '\r') cur += c;
  }
  row.push(cur);
  if (row.length > 1 || row[0] !== '') rows.push(row);
  return rows;
}

const csvNum = (v, dflt) => {
  const s = String(v == null ? '' : v).trim();
  if (!s) return dflt;
  const n = Number(s.replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
};

/* lee un CSV de productos/clientes, valida fila por fila y guarda los válidos */
async function importCsvRows(kind, file) {
  const t = CSV_TPL[kind];
  if (!file) return;
  let rows;
  try { rows = parseCsv(await file.text()); } catch (e) { toast('No se pudo leer el archivo', true); return; }
  if (!rows.length) { toast('El archivo está vacío', true); return; }

  const norm = (s) => String(s == null ? '' : s).trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
  const head = rows[0];
  const isHeader = head.some((c) => t.cols.some((k) => t.al[k].map(norm).includes(norm(c))));
  const idx = {};
  t.cols.forEach((k, i) => {
    idx[k] = isHeader ? head.findIndex((c) => t.al[k].map(norm).includes(norm(c))) : i;
  });
  if (isHeader && idx.nombre < 0) { toast('El CSV no tiene columna “nombre”', true); return; }

  const existing = await Store.list(kind);
  const errs = [], seen = new Set(), seenNames = new Set();
  let ok = 0;
  let deps = null; // cache de departamentos (productos)

  for (let r = isHeader ? 1 : 0; r < rows.length; r++) {
    const row = rows[r];
    if (!row.some((c) => String(c).trim())) continue;
    const val = (k) => String(idx[k] == null || idx[k] < 0 || row[idx[k]] == null ? '' : row[idx[k]]).trim();
    const line = r + 1;

    if (kind === 'products') {
      const name = val('nombre');
      if (!name) { errs.push(`Fila ${line}: falta el nombre`); continue; }
      const price = csvNum(val('precio'), NaN);
      if (!Number.isFinite(price) || price <= 0) { errs.push(`Fila ${line}: precio inválido (“${val('precio')}”)`); continue; }
      const cost = csvNum(val('costo'), 0), tax = csvNum(val('iva'), 19);
      const stock = csvNum(val('stock'), 0), min = csvNum(val('minimo'), 0);
      if (![cost, tax, stock, min].every(Number.isFinite) || cost < 0 || tax < 0 || tax > 100 || stock < 0 || min < 0) {
        errs.push(`Fila ${line}: números inválidos en costo/iva/stock/mínimo`); continue;
      }
      const sku = val('sku');
      const key = (sku || name).toLowerCase();
      if (seen.has(key) || seenNames.has(name.toLowerCase())) { errs.push(`Fila ${line}: “${name}” repetido en el archivo`); continue; }
      if (existing.some((p) => (sku && String(p.sku || '').toLowerCase() === sku.toLowerCase())
        || String(p.name || '').toLowerCase() === name.toLowerCase())) {
        errs.push(`Fila ${line}: “${name}” ya existe en el catálogo`); continue;
      }
      seen.add(key);
      seenNames.add(name.toLowerCase());
      if (!deps) deps = await Store.list('departments');
      let dep = deps.find((d) => String(d.name || '').toLowerCase() === val('departamento').toLowerCase());
      if (!dep && val('departamento')) {
        dep = await Store.save('departments', { name: val('departamento'), sort: deps.length + 1 });
        deps.push(dep);
      }
      await Store.save('products', {
        sku, name, department_id: dep ? dep.id : null, barcode: val('codigo_barras'),
        cost, price, tax_pct: tax, stock, unit: val('unidad') || 'pza', min_stock: min, active: 1,
      });
      ok++;
    } else {
      const name = val('nombre');
      if (!name) { errs.push(`Fila ${line}: falta el nombre`); continue; }
      const email = val('email');
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { errs.push(`Fila ${line}: email inválido (“${email}”)`); continue; }
      const limit = csvNum(val('limite_credito'), 0);
      if (!Number.isFinite(limit) || limit < 0) { errs.push(`Fila ${line}: límite de crédito inválido`); continue; }
      const nit = val('nit');
      const key = (nit || name).toLowerCase();
      if (seen.has(key) || seenNames.has(name.toLowerCase())) { errs.push(`Fila ${line}: “${name}” repetido en el archivo`); continue; }
      if (existing.some((c) => (nit && String(c.nit || c.rfc || '').toLowerCase() === nit.toLowerCase())
        || (!nit && String(c.name || '').toLowerCase() === name.toLowerCase()))) {
        errs.push(`Fila ${line}: “${name}” ya existe en la lista de clientes`); continue;
      }
      seen.add(key);
      seenNames.add(name.toLowerCase());
      await Store.save('customers', {
        name, nit, phone: val('telefono'), email, address: val('direccion'),
        credit_limit: limit, created_at: now(),
      });
      ok++;
    }
  }

  const noun = kind === 'products' ? 'productos' : 'clientes';
  const m = modal(`<h3>Importación de ${noun}</h3>
    <p><b>${ok} ${noun} importados</b> de ${rows.length - (isHeader ? 1 : 0)} filas leídas.</p>
    ${errs.length ? `<div class="tbl-wrap" style="max-height:40vh"><table class="tbl"><tbody>
      ${errs.map((e) => `<tr><td class="bad">${esc(e)}</td></tr>`).join('')}</tbody></table></div>
      <p class="muted" style="font-size:12px">Las filas con errores NO se importaron; corrígelas y vuelve a importar el archivo.</p>` : ''}
    <div class="modal-actions"><button class="btn btn-primary" id="imp-ok">Aceptar</button></div>`);
  $('#imp-ok', m).onclick = () => { closeModal(); navigate(kind === 'products' ? 'productos' : 'clientes'); };
  if (ok) toast(`${ok} ${noun} importados`);
}

/* ================================================================
   EXPORTACIÓN A CSV (misma estructura que las plantillas de importación)
   ================================================================ */
const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[;\n\r"]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

/* fecha legible y que Excel entiende: 2026-12-05 14:30:00 (hora local) */
const csvDT = (ms) => {
  const d = new Date(Number(ms) || 0), p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

async function exportCsv(kind) {
  let file, cols, rows;
  if (kind === 'products' || kind === 'customers') {
    const t = CSV_TPL[kind];
    cols = t.cols; // idénticas a la plantilla → el archivo re-importa sin tocar nada
    file = t.file.replace('plantilla_', 'export_');
    const list = await Store.list(kind);
    if (kind === 'products') {
      const deps = await Store.list('departments');
      const dn = (id) => (deps.find((d) => Number(d.id) === Number(id)) || {}).name || '';
      rows = list.map((p) => [p.name, p.sku, dn(p.department_id), p.barcode, p.cost, p.price, p.tax_pct, p.stock, p.unit, p.min_stock]);
    } else {
      rows = list.map((c) => [c.name, c.nit || c.rfc || '', c.phone, c.email, c.address, c.credit_limit]);
    }
  } else if (kind === 'invoices') {
    file = 'export_facturas.csv';
    cols = ['fecha', 'cufe', 'nit', 'razon_social', 'tipo_operacion', 'regimen', 'total'];
    const list = await Store.list('invoices');
    rows = list.map((f) => [csvDT(f.created_at), f.cufe || f.uuid || '', f.nit_cliente, f.razon_social, f.tipo_operacion, f.regimen, f.total]);
  } else if (kind === 'purchases') {
    file = 'export_compras.csv';
    cols = ['fecha', 'proveedor', 'referencia', 'total'];
    const sups = await Store.list('suppliers');
    const list = await Store.list('purchases');
    rows = list.map((p) => [csvDT(p.created_at),
      (sups.find((s) => Number(s.id) === Number(p.supplier_id)) || {}).name || '', p.invoice_ref || '', p.total]);
  } else { // movements (inventario)
    file = 'export_inventario.csv';
    cols = ['fecha', 'producto', 'tipo', 'cantidad', 'motivo', 'referencia'];
    const prods = await Store.list('products');
    const list = await Store.list('inventory_movements');
    rows = list.map((m) => [csvDT(m.created_at),
      (prods.find((x) => Number(x.id) === Number(m.product_id)) || {}).name || '', m.type, m.qty, m.reason || '', m.ref || '']);
  }
  const txt = '\uFEFF' + cols.join(';') + '\n' + rows.map((r) => r.map(csvCell).join(';')).join('\n') + '\n';
  downloadText(file, txt, 'text/csv;charset=utf-8');
  toast(`${rows.length} filas exportadas`);
}

/* ================================================================
   USUARIOS
   ================================================================ */
async function renderUsuarios() {
  const users = await Store.list('users');
  $('#view').innerHTML = `
    <div class="card row spread">
      <span class="muted">Control de acceso: cada usuario inicia sesión con su contraseña y rol.</span>
      <button class="btn btn-primary" id="us-new">+ Nuevo usuario</button>
    </div>
    <div class="card"><table class="tbl">
      <thead><tr><th>Usuario</th><th>Nombre</th><th>Rol</th><th>Estado</th><th></th></tr></thead>
      <tbody>${users.map((u) => `<tr><td><b>${esc(u.username)}</b></td><td>${esc(u.name || '')}</td>
        <td><span class="tag">${esc(u.role)}</span></td>
        <td>${u.active ? '<span class="tag verde">activo</span>' : '<span class="tag rojo">inactivo</span>'}</td>
        <td class="num">
          <button class="btn btn-sm" data-edit="${u.id}">✎</button>
          <button class="btn btn-sm btn-bad" data-del="${u.id}">✕</button></td></tr>`).join('')}</tbody>
    </table></div>`;
  $('#us-new').onclick = () => userModal(null, async (u, isNew) => {
    if (isNew) await Store.save('users', u); else await Store.put('users', u);
    toast('Usuario guardado'); renderUsuarios();
  });
  $('#view').onclick = async (e) => {
    const ed = e.target.closest('[data-edit]'), dl = e.target.closest('[data-del]');
    if (ed) userModal(users.find((u) => Number(u.id) === Number(ed.dataset.edit)), async (u) => { await Store.put('users', u); renderUsuarios(); });
    if (dl) {
      const id = Number(dl.dataset.del);
      if (id === (Store.user && Store.user.id)) { toast('No puedes eliminarte a ti mismo', true); return; }
      if (!confirm('¿Eliminar usuario?')) return;
      await Store.del('users', id); renderUsuarios();
    }
  };
}

function userModal(u, onSave) {
  const isNew = !u;
  u = u || { username: '', name: '', role: 'cajero', active: 1 };
  const m = modal(`
    <h3>${isNew ? 'Nuevo usuario' : 'Editar usuario'}</h3>
    <div class="grid2">
      <div><label class="fl">Usuario *</label><input id="um-user" value="${esc(u.username)}"></div>
      <div><label class="fl">Nombre</label><input id="um-name" value="${esc(u.name || '')}"></div>
      <div><label class="fl">Rol</label>
        <select id="um-role">${['admin', 'supervisor', 'vendedor', 'cajero'].map((r) => `<option ${r === u.role ? 'selected' : ''}>${r}</option>`).join('')}</select></div>
      <div><label class="fl">Contraseña ${isNew ? '*' : '(vacía = no cambiar)'}</label>
        <input id="um-pass" type="password" autocomplete="new-password"></div>
    </div>
    <label class="row" style="margin-top:10px"><input type="checkbox" id="um-active" ${u.active ? 'checked' : ''}> Activo</label>
    <div class="modal-actions">
      <button class="btn" id="um-cancel">Cancelar</button>
      <button class="btn btn-primary" id="um-ok">Guardar</button>
    </div>`);
  $('#um-cancel', m).onclick = closeModal;
  $('#um-ok', m).onclick = () => {
    const username = $('#um-user', m).value.trim().toLowerCase();
    if (!username) { toast('Usuario obligatorio', true); return; }
    if (isNew && !$('#um-pass', m).value) { toast('Contraseña obligatoria', true); return; }
    onSave({
      ...u, username, name: $('#um-name', m).value.trim(), role: $('#um-role', m).value,
      active: $('#um-active', m).checked ? 1 : 0, password: $('#um-pass', m).value,
    }, isNew).then(closeModal);
  };
}

/* ================================================================
   CONFIGURACIÓN + RESPALDOS
   ================================================================ */
async function renderConfig() {
  await Store.getConfig().then((c) => { S.config = c; });
  const c = S.config;
  const server = Store.mode === 'server';
  $('#view').innerHTML = `
    <div class="grid2">
      <div class="card">
        <h3 style="margin-bottom:10px">Datos del negocio</h3>
        <div class="grid2">
          <div><label class="fl">Nombre comercial</label><input id="cf-name" value="${esc(c.business_name || '')}"></div>
          <div><label class="fl">NIT</label><input id="cf-nit" placeholder="900000000-1" value="${esc(c.business_nit || c.business_rfc || '')}"></div>
          <div><label class="fl">Dirección</label><input id="cf-addr" value="${esc(c.business_address || '')}"></div>
          <div><label class="fl">Teléfono</label><input id="cf-phone" value="${esc(c.business_phone || '')}"></div>
          <div><label class="fl">IVA %</label><input id="cf-tax" type="number" step="any" value="${c.tax_pct || 19}"></div>
          <div><label class="fl">Moneda</label><input id="cf-cur" value="${esc(c.currency || '$')}"></div>
        </div>
        <label class="fl" style="margin-top:8px">Encabezado del ticket (una línea por renglón)</label>
        <textarea id="cf-header">${esc(c.ticket_header || '')}</textarea>
        <label class="fl" style="margin-top:8px">Pie del ticket</label>
        <textarea id="cf-footer">${esc(c.ticket_footer || '')}</textarea>
        <button class="btn btn-primary btn-block" id="cf-save" style="margin-top:12px">Guardar configuración</button>
      </div>
      <div>
        <div class="card">
          <h3 style="margin-bottom:10px">Dispositivos ${server ? '' : '<span class="tag ambar">solo servidor</span>'}</h3>
          <div class="grid2">
            <div><label class="fl">Puerto báscula (COM…)</label><input id="cf-scale" value="${esc(c.scale_port || '')}" ${server ? '' : 'disabled'}></div>
            <div><label class="fl">Baudios</label><input id="cf-scaleb" value="${esc(c.scale_baud || '9600')}" ${server ? '' : 'disabled'}></div>
            <div><label class="fl">Puerto impresora ESC/POS</label><input id="cf-print" value="${esc(c.print_port || '')}" ${server ? '' : 'disabled'}></div>
            <div><label class="fl">Baudios</label><input id="cf-printb" value="${esc(c.print_baud || '9600')}" ${server ? '' : 'disabled'}></div>
          </div>
          <p class="muted" style="margin-top:8px;font-size:12px">La impresión térmica también funciona desde el navegador con Imprimir ticket (driver ESC/POS).</p>
          <button class="btn btn-block" id="cf-save-dev" style="margin-top:10px" ${server ? '' : 'disabled'}>Guardar dispositivos</button>
          <hr style="margin:12px 0;border:none;border-top:1px solid var(--line)">
          <b style="font-size:13px">Diagnóstico ${server ? '' : '<span class="tag ambar">solo servidor</span>'}</b>
          <div class="row" style="margin-top:8px">
            <button class="btn btn-sm" id="dt-ports" ${server ? '' : 'disabled'}>🔌 Listar puertos</button>
            <select id="dt-port" ${server ? '' : 'disabled'} style="min-width:150px"><option value="">— puerto —</option></select>
          </div>
          <div class="row" style="margin-top:8px">
            <button class="btn btn-sm" id="dt-scale" ${server ? '' : 'disabled'}>⚖ Probar báscula</button>
            <button class="btn btn-sm" id="dt-print" ${server ? '' : 'disabled'}>🖨 Probar impresora</button>
          </div>
          <div id="dt-out" class="muted" style="font-size:12px;margin-top:6px"></div>
        </div>
        <div class="card">
          <h3 style="margin-bottom:10px">Respaldo</h3>
          <div class="row">
            <button class="btn" id="cf-export">⬇ Exportar JSON</button>
            <button class="btn" id="cf-import" ${server ? 'disabled title="Importar solo en modo web"' : ''}>⬆ Importar JSON</button>
            ${server ? '<span class="muted" style="font-size:12px">Respaldo automático diario en la carpeta <b>respaldos/</b> junto al ejecutable (últimos 7).</span>' : ''}
          </div>
          ${server ? '' : '<button class="btn btn-bad btn-block" id="cf-reset" style="margin-top:10px">🗑 Borrar todos los datos del navegador</button>'}
        </div>
        ${server && Store.user && Store.user.role === 'admin' ? `
        <div class="card">
          <h3 style="margin-bottom:10px">Configuración avanzada</h3>
          <p class="muted" style="font-size:12px">Cambia la base de datos del sistema (local o en la nube), genera la información semilla o exporta la información actual hacia ella. Requiere contraseña.</p>
          <button class="btn btn-block" id="cf-adv">Cambiar base de datos…</button>
        </div>` : ''}
      </div>
    </div>`;
  const collect = () => ({
    business_name: $('#cf-name').value, business_nit: $('#cf-nit').value,
    business_address: $('#cf-addr').value, business_phone: $('#cf-phone').value,
    tax_pct: $('#cf-tax').value, currency: $('#cf-cur').value,
    ticket_header: $('#cf-header').value, ticket_footer: $('#cf-footer').value,
  });
  $('#cf-save').onclick = async () => {
    try {
      await Store.setConfig(collect());
      S.config = { ...S.config, ...collect() };
      toast('Configuración guardada');
    } catch (e) { toast(e.message, true); }
  };
  $('#cf-save-dev').onclick = async () => {
    const d = { scale_port: $('#cf-scale').value, scale_baud: $('#cf-scaleb').value, print_port: $('#cf-print').value, print_baud: $('#cf-printb').value };
    try { await Store.setConfig(d); S.config = { ...S.config, ...d }; toast('Dispositivos guardados'); }
    catch (e) { toast(e.message, true); }
  };
  // diagnóstico de dispositivos (solo servidor)
  if ($('#dt-ports')) $('#dt-ports').onclick = async () => {
    try {
      const r = await Store.req('GET', 'api/ports');
      const ps = r.ports || [];
      $('#dt-port').innerHTML = ps.length
        ? '<option value="">— puerto —</option>' + ps.map((p) => `<option value="${esc(p.name)}">${esc(p.name)} (${esc(p.kind)})</option>`).join('')
        : '<option value="">sin puertos serie</option>';
      $('#dt-out').textContent = ps.length ? `${ps.length} puerto(s) serie encontrado(s)` : 'No se detectaron puertos serie';
    } catch (e) { $('#dt-out').textContent = e.message; }
  };
  if ($('#dt-scale')) $('#dt-scale').onclick = async () => {
    $('#dt-out').textContent = 'Leyendo báscula…';
    try {
      const r = await Store.scale($('#dt-port').value);
      $('#dt-out').textContent = `Báscula OK — peso: ${r.weight}  (raw: ${String(r.raw || '').slice(0, 60)})`;
    } catch (e) { $('#dt-out').textContent = 'Báscula → ' + e.message; }
  };
  if ($('#dt-print')) $('#dt-print').onclick = async () => {
    $('#dt-out').textContent = 'Enviando prueba de impresión…';
    try {
      const r = await Store.req('POST', 'api/print', { text: 'PRUEBA MultiPoint\nNIT: ' + (S.config.business_nit || '') + '\n', port: $('#dt-port').value });
      $('#dt-out').textContent = `Impresora OK — ${r.bytes} bytes enviados`;
    } catch (e) { $('#dt-out').textContent = 'Impresora → ' + e.message; }
  };
  $('#cf-export').onclick = exportBackup;
  if ($('#cf-import')) $('#cf-import').onclick = () => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'application/json';
    inp.onchange = async () => {
      const f = inp.files[0];
      if (!f) return;
      try {
        const data = JSON.parse(await f.text());
        for (const r of RES) if (Array.isArray(data[r])) setLColl(r, data[r]);
        // Normalizar usernames a minúsculas (el servidor los guarda tal cual)
        const users = getLColl('users');
        let changed = false;
        for (const u of users) {
          if (u.username && u.username !== u.username.toLowerCase()) {
            u.username = u.username.toLowerCase();
            changed = true;
          }
        }
        if (changed) setLColl('users', users);
        if (data.config) setLColl('config', [data.config]);
        toast('Respaldo importado');
        await Store.logout();
        location.reload();
      } catch (e) { toast('Archivo inválido: ' + e.message, true); }
    };
    inp.click();
  };
  if ($('#cf-reset')) $('#cf-reset').onclick = () => {
    if (!confirm('¿Borrar TODOS los datos de este navegador?')) return;
    Object.keys(localStorage).filter((k) => k.startsWith('mp.')).forEach((k) => localStorage.removeItem(k));
    location.reload();
  };
  if ($('#cf-adv')) $('#cf-adv').onclick = advConfig;
}

/* ================================================================
   CONFIGURACIÓN AVANZADA: cambio de base de datos (con contraseña)
   ================================================================ */
function advConfig() {
  const m = modal(`<h3>Configuración avanzada</h3>
    <p class="muted">Introduce la contraseña de administración para cambiar la base de datos.</p>
    <label class="fl">Contraseña</label>
    <input type="password" id="adv-pass" autocomplete="off">
    <div id="adv-msg" class="bad" style="font-size:12px;min-height:16px"></div>
    <div class="modal-actions">
      <button class="btn" id="adv-cancel">Cancelar</button>
      <button class="btn btn-primary" id="adv-ok">Continuar</button>
    </div>`);
  $('#adv-cancel', m).onclick = closeModal;
  $('#adv-pass', m).addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#adv-ok', m).click(); });
  $('#adv-ok', m).onclick = async () => {
    try {
      const r = await Store.req('POST', 'api/advanced/unlock', { password: $('#adv-pass', m).value });
      advForm($('#adv-pass', m).value, r.db_url || '');
    } catch (e) { $('#adv-msg', m).textContent = e.message; }
  };
  setTimeout(() => $('#adv-pass', m).focus(), 50);
}

function advForm(pass, dbUrl) {
  const m = modal(`<h3>Cambio de base de datos</h3>
    <label class="fl">URL de la base de datos (MySQL o MariaDB, local o en la nube)</label>
    <input id="adv-url" value="${esc(dbUrl)}" placeholder="mysql://usuario:contrasena@host:3306/base" spellcheck="false">
    <p class="muted" style="font-size:12px">Si el servidor remoto exige TLS, añade <b>?ssl-mode=REQUIRED</b> al final de la URL.</p>
    <label class="fl">Qué datos se cargan</label>
    <select id="adv-act">
      <option value="export">Exportar la información actual hacia el nuevo servidor</option>
      <option value="seed">Generar la información semilla (como al iniciar el programa)</option>
    </select>
    <p class="muted" style="font-size:12px">Al guardar, la aplicación cierra la sesión y vuelve a arrancar contra la nueva base de datos.</p>
    <div class="modal-actions">
      <button class="btn" id="adv-back">Volver</button>
      <button class="btn btn-primary" id="adv-save">Guardar y aplicar</button>
    </div>`);
  $('#adv-back', m).onclick = advConfig;
  $('#adv-save', m).onclick = async () => {
    const url = $('#adv-url', m).value.trim();
    const action = $('#adv-act', m).value;
    if (!url) { toast('Escribe la URL de la base de datos', true); return; }
    if (action === 'export' && !confirm('Se copiará la información ACTUAL hacia el nuevo servidor (se sobrescribirá lo que ya tenga). ¿Continuar?')) return;
    const btn = $('#adv-save', m);
    btn.disabled = true; btn.textContent = 'Aplicando…';
    try {
      await Store.req('POST', 'api/advanced/apply', { password: pass, db_url: url, action });
      toast('Configuración guardada. Cerrando sesión…');
      setTimeout(async () => {
        try { await Store.logout(); } catch (e) { /* nada */ }
        location.reload();
      }, 2500);
    } catch (e) {
      toast(e.message, true);
      btn.disabled = false; btn.textContent = 'Guardar y aplicar';
    }
  };
}

async function exportBackup() {
  try {
    const data = { app: 'MultiPointFull', version: 1, exported_at: new Date().toISOString(), config: S.config };
    for (const r of RES) data[r] = await Store.list(r);
    const ts = await Store.list('tickets');
    for (const t of ts) {
      try { t.lines = (await Store.ticketDetail(t.id)).lines; } catch (e) { t.lines = t.lines || []; }
    }
    data.tickets = ts;
    downloadText(`multipoint_respaldo_${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data, null, 1), 'application/json');
    toast('Respaldo exportado');
  } catch (e) { toast('Error al exportar: ' + e.message, true); }
}

/* ================================================================
   Atajos de teclado + arranque
   ================================================================ */
document.addEventListener('keydown', (e) => {
  if (!Store.user || $('#modal-root').children.length) return;
  if (S.view !== 'venta') return;
  if (e.key === 'F1') { e.preventDefault(); showGuideModal(); }
  if (e.key === 'F2') { e.preventDefault(); const i = $('#pos-search'); if (i) i.focus(); }
  if (e.key === 'F3') { e.preventDefault(); const i = $('#pos-customer-id'); if (i) i.focus(); }
  if (e.key === 'F12') { e.preventDefault(); cobrar(); }
});

/* Abre un modal breve que avisa que se está abriendo la guía de usuario y se cierra solo. */
function showGuideModal() {
  const m = modal(`
    <h3>Guía de usuario</h3>
    <p class="muted">Se está abriendo la guía de usuario en PDF…</p>
  `);
  setTimeout(closeModal, 3000);
}

boot();


