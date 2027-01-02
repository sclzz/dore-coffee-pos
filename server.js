require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const ws = require('ws');
const { createClient } = require('@supabase/supabase-js');

const app = express();
const PORT = process.env.PORT || 3000;

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://yumuueyhtihevlprmanr.supabase.co';
const SUPABASE_PUBLIC_KEY =
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  '';

// Public client strictly uses publishable/anon key so RLS is ALWAYS enforced
const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLIC_KEY, {
  realtime: { transport: ws },
});

app.use(cors());
app.use(express.json({ limit: '8mb' }));

// Redirect unregistered or inactive table query params directly to dedicated error page (no menu flash)
app.get(['/', '/index.html'], async (req, res, next) => {
  const rawTable = req.query.table || req.query.meja;
  if (rawTable) {
    const clean = String(rawTable).trim();
    const tableNum = /^\d+$/.test(clean) ? clean.padStart(2, '0') : clean.toUpperCase();
    try {
      const { data: tableInfo, error } = await supabase
        .from('cafe_tables')
        .select('number, is_active')
        .eq('number', tableNum)
        .maybeSingle();
      if (!error && !tableInfo) {
        return res.redirect(
          302,
          `/error.html?reason=invalid-table&table=${encodeURIComponent(tableNum)}`
        );
      }
      if (!error && tableInfo && tableInfo.is_active === false) {
        return res.redirect(
          302,
          `/error.html?reason=inactive-table&table=${encodeURIComponent(tableNum)}`
        );
      }
    } catch (err) {
      console.error('Table redirect check error:', err);
    }
  }
  return next();
});

app.use(express.static(path.join(__dirname, 'public')));

function normalizeProductAddons(raw) {
  if (!Array.isArray(raw)) return [];
  const cleaned = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || '').trim().slice(0, 60);
    if (!name) continue;
    const description = String(item.description || '').trim().slice(0, 100);
    const price = Math.max(0, Math.round(Number(item.price || 0)));
    if (!Number.isFinite(price)) continue;
    cleaned.push({ name, description, price });
    if (cleaned.length >= 20) break;
  }
  return cleaned;
}

// Helper mappers (snake_case DB <-> camelCase API)
function mapProduct(p, includeCost = false) {
  const stock = p.stock !== undefined && p.stock !== null ? Number(p.stock) : 0;
  const lowStockThreshold =
    p.low_stock_threshold !== undefined && p.low_stock_threshold !== null
      ? Number(p.low_stock_threshold)
      : 5;
  const isAvailable = p.is_available !== false;
  const mapped = {
    id: p.id,
    category: p.category,
    name: p.name,
    price: Number(p.price || 0),
    description: p.description || '',
    badge: p.badge || '',
    isDrink: Boolean(p.is_drink),
    image: p.image || '',
    isAvailable,
    stock,
    lowStockThreshold,
    isOrderable: isAvailable && stock > 0,
    station: p.station === 'kitchen' ? 'kitchen' : 'bar',
    addons: normalizeProductAddons(p.addons),
  };
  if (includeCost) {
    mapped.costPrice = Number(p.cost_price || 0);
  }
  return mapped;
}

function mapCategory(c, productCount = 0) {
  return {
    id: c.id,
    name: c.name,
    description: c.description || '',
    icon: c.icon || 'restaurant_menu',
    image: c.image || '',
    isActive: c.is_active !== false,
    sortOrder: Number(c.sort_order || 0),
    productCount: Number(productCount || 0),
  };
}

function slugifyCategoryId(name) {
  const base = String(name || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return base || `cat-${Date.now()}`;
}

function mapOrder(o) {
  return {
    id: o.id,
    table: o.table_number,
    customerName: o.customer_name,
    orderType: o.order_type,
    items: o.items || [],
    subtotal: Number(o.subtotal || 0),
    tax: Number(o.tax || 0),
    serviceFee: Number(o.service_fee || 0),
    taxPercent: o.tax_percent !== undefined && o.tax_percent !== null ? Number(o.tax_percent) : 10,
    servicePercent: o.service_percent !== undefined && o.service_percent !== null ? Number(o.service_percent) : 0,
    total: Number(o.total || 0),
    specialInstructions: o.special_instructions || '',
    status: o.status,
    paymentStatus: o.payment_status,
    paymentMethod: o.payment_method,
    amountPaid: o.amount_paid,
    change: o.change,
    paidAt: o.paid_at,
    timeString: o.time_string || '',
    createdAt: o.created_at,
  };
}

// Trusted staff roles (strictly read from read-only Supabase Auth app_metadata, NEVER user_metadata)
const ALLOWED_STAFF_ROLES = new Set(['owner', 'admin', 'kasir']);
const OWNER_ADMIN_ROLES = new Set(['owner', 'admin']);

function getTrustedStaffRole(user) {
  const role = String(user?.app_metadata?.role || '').trim().toLowerCase();
  return ALLOWED_STAFF_ROLES.has(role) ? role : null;
}

function isStaffAccountActive(user) {
  if (user?.app_metadata?.is_active === false) return false;
  if (user?.banned_until) {
    const bannedDate = new Date(user.banned_until);
    if (!Number.isNaN(bannedDate.getTime()) && bannedDate.getTime() > Date.now()) {
      return false;
    }
  }
  return true;
}

function formatRoleLabel(role) {
  if (role === 'owner') return 'Owner';
  if (role === 'admin') return 'Admin';
  if (role === 'kasir') return 'Kasir & Barista';
  return 'User';
}

function formatStaffUser(user) {
  const meta = user?.user_metadata || {};
  const role = getTrustedStaffRole(user);
  const email = user?.email || '';
  const fallbackName = email ? email.split('@')[0] : 'Admin';
  return {
    id: user.id,
    email,
    name: String(meta.name || '').trim() || fallbackName,
    role: role || 'user',
    roleLabel: formatRoleLabel(role),
    shift: String(meta.shift || '').trim() || formatRoleLabel(role),
    avatarUrl: String(meta.avatar_url || '').trim(),
    avatarPath: String(meta.avatar_path || '').trim(),
    isActive: isStaffAccountActive(user),
  };
}

function formatRupiahLog(amount) {
  const num = Math.round(Number(amount || 0));
  return 'Rp' + num.toLocaleString('id-ID');
}

const ORDER_STATUS_LABELS = {
  pending: 'Menunggu',
  processing: 'Diproses',
  completed: 'Selesai',
  cancelled: 'Dibatalkan',
};

// Fail-safe trusted activity logger (NEVER throws, NEVER breaks POS/menu/business transactions)
async function logStaffActivity(authClient, {
  action,
  category,
  description,
  entityType = null,
  entityId = null,
  oldValues = null,
  newValues = null,
  status = 'success',
}) {
  if (!authClient || !action || !category) return null;
  try {
    const { data, error } = await authClient.rpc('record_activity_log', {
      p_action: String(action),
      p_category: String(category),
      p_description: String(description || ''),
      p_entity_type: entityType ? String(entityType) : null,
      p_entity_id: entityId !== null && entityId !== undefined ? String(entityId) : null,
      p_old_values: oldValues || null,
      p_new_values: newValues || null,
      p_status: status === 'failed' ? 'failed' : 'success',
    });
    if (error) {
      console.error('logStaffActivity RPC error:', error.message || error);
      return null;
    }
    return data;
  } catch (err) {
    console.error('logStaffActivity exception:', err.message || err);
    return null;
  }
}

async function logLoginFailure(email, reason) {
  try {
    const { error } = await supabase.rpc('record_login_failure', {
      p_email: String(email || '').trim().toLowerCase(),
      p_reason: String(reason || 'Email atau password salah'),
    });
    if (error) {
      console.error('logLoginFailure RPC error:', error.message || error);
    }
  } catch (err) {
    console.error('logLoginFailure exception:', err.message || err);
  }
}

// Helper: optionally identify staff caller on public-or-staff routes (e.g. POST /api/orders from POS)
async function resolveOptionalStaff(req) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return null;
  try {
    const authClient = createClient(SUPABASE_URL, SUPABASE_PUBLIC_KEY, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
      realtime: { transport: ws },
    });
    const { data, error } = await authClient.auth.getUser(token);
    if (error || !data?.user) return null;
    const role = getTrustedStaffRole(data.user);
    if (!role || !isStaffAccountActive(data.user)) return null;
    return { user: data.user, role, authClient };
  } catch (_) {
    return null;
  }
}

// Helper: Update authenticated user via Supabase Auth GoTrue REST API using their verified JWT
async function updateSupabaseAuthUser(accessToken, payload) {
  const resp = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      apikey: SUPABASE_PUBLIC_KEY,
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify(payload),
  });
  const body = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const msg = body.msg || body.error_description || body.error || 'Gagal memperbarui akun Supabase Auth';
    const err = new Error(msg);
    err.status = resp.status;
    throw err;
  }
  return body;
}

// Auth middleware for Admin/Staff routes
async function requireAdmin(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  if (!token) {
    return res.status(401).json({ error: 'Unauthorized: Login admin diperlukan' });
  }

  try {
    const authClient = createClient(SUPABASE_URL, SUPABASE_PUBLIC_KEY, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
      realtime: { transport: ws },
    });
    const { data, error } = await authClient.auth.getUser(token);
    if (error || !data?.user) {
      return res.status(401).json({ error: 'Sesi tidak valid atau sudah berakhir' });
    }

    const trustedRole = getTrustedStaffRole(data.user);
    if (!trustedRole) {
      return res.status(403).json({
        error: 'Akses ditolak: akun ini tidak memiliki role owner, admin, atau kasir.',
      });
    }

    if (!isStaffAccountActive(data.user)) {
      return res.status(403).json({
        error: 'Akun ini telah dinonaktifkan. Hubungi Owner atau Admin.',
      });
    }

    req.adminUser = data.user;
    req.adminRole = trustedRole;
    req.adminToken = token;
    req.authClient = authClient;
    // Always bind req.db to the verified user JWT client so Supabase RLS is enforced on every query
    req.db = authClient;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Gagal memverifikasi sesi admin' });
  }
}

// Strict middleware for Owner & Admin only features (Kelola Akun, Riwayat Aktivitas, Pengaturan Sistem)
function requireOwnerOrAdmin(req, res, next) {
  if (!OWNER_ADMIN_ROLES.has(req.adminRole)) {
    return res.status(403).json({
      error: 'Akses ditolak: hanya Owner dan Admin yang dapat mengakses fitur ini.',
    });
  }
  next();
}

// Server-Sent Events (SSE) for local real-time notifications
let sseClients = [];

function broadcastEvent(eventName, payload) {
  const dataString = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  sseClients.forEach((client) => {
    try {
      client.res.write(dataString);
    } catch (e) {
      // client disconnected
    }
  });
}

app.get('/api/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write('\n');

  const clientId = Date.now();
  sseClients.push({ id: clientId, res });

  req.on('close', () => {
    sseClients = sseClients.filter((c) => c.id !== clientId);
  });
});

function mapStoreSettings(s = {}) {
  return {
    storeName: s.store_name || 'DORE Coffee & Pastry',
    tagline: s.tagline || '',
    address: s.address || '',
    phone: s.phone || '',
    taxPercent: Number(s.tax_percent || 0),
    servicePercent: Number(s.service_percent || 0),
    wifiSsid: s.wifi_ssid || 'DORE_Guest',
    wifiPassword: s.wifi_password || 'dorecoffee2026',
    aboutTitle: s.about_title || 'Tentang DORE Coffee & Pastry',
    aboutBadge: s.about_badge ?? '100% Halal',
    aboutDescription:
      s.about_description ||
      'Kami memanggang biji kopi artisan pilihan dan membuat pastry segar setiap pagi. Jika ada masukan rasa atau preferensi seduhan, beri tahu barista kami.',
    hoursWeekday: s.hours_weekday || '06:30 – 22:00',
    hoursWeekend: s.hours_weekend || '06:30 – 03:00',
    updatedAt: s.updated_at || null,
  };
}

// 1. Menu API (Public — hanya menampilkan kategori aktif & produk dalam kategori aktif)
app.get('/api/menu', async (req, res) => {
  try {
    const [settingsRes, catRes, prodRes, addonRes] = await Promise.all([
      supabase.from('store_settings').select('*').eq('id', 'default').maybeSingle(),
      supabase.from('categories').select('*').order('sort_order', { ascending: true }).order('name', { ascending: true }),
      supabase.from('products').select('*').order('id', { ascending: true }),
      supabase.from('addons').select('*'),
    ]);

    if (catRes.error) throw catRes.error;
    if (prodRes.error) throw prodRes.error;

    const allCats = catRes.data || [];
    const allProds = prodRes.data || [];

    // Hitung jumlah produk per kategori
    const countByCat = {};
    allProds.forEach((p) => {
      if (p.category) countByCat[p.category] = (countByCat[p.category] || 0) + 1;
    });

    // Kategori aktif untuk customer (selalu sertakan 'all' di awal)
    const activeCats = allCats.filter((c) => c.id === 'all' || c.is_active !== false);
    const activeCatIdSet = new Set(activeCats.filter((c) => c.id !== 'all').map((c) => c.id));
    const visibleProducts = allProds.filter((p) => activeCatIdSet.has(p.category)).map(mapProduct);

    const s = settingsRes.data || {};
    res.json({
      settings: mapStoreSettings(s),
      categories: activeCats.map((c) => mapCategory(c, c.id === 'all' ? visibleProducts.length : (countByCat[c.id] || 0))),
      products: visibleProducts,
      addons: addonRes.data || [],
    });
  } catch (err) {
    console.error('GET /api/menu error:', err);
    res.status(500).json({ error: 'Gagal memuat menu dari database' });
  }
});

// 1b. Admin Menu API (Admin only — seluruh kategori aktif & nonaktif + jumlah produk + seluruh produk)
app.get('/api/admin/menu', requireAdmin, async (req, res) => {
  try {
    const [settingsRes, catRes, prodRes, addonRes] = await Promise.all([
      req.db.from('store_settings').select('*').eq('id', 'default').maybeSingle(),
      req.db.from('categories').select('*').order('sort_order', { ascending: true }).order('name', { ascending: true }),
      req.db.from('products').select('*').order('id', { ascending: true }),
      req.db.from('addons').select('*'),
    ]);

    if (catRes.error) throw catRes.error;
    if (prodRes.error) throw prodRes.error;

    const allCats = catRes.data || [];
    const allProds = prodRes.data || [];
    const countByCat = {};
    allProds.forEach((p) => {
      if (p.category) countByCat[p.category] = (countByCat[p.category] || 0) + 1;
    });

    const canViewCost = OWNER_ADMIN_ROLES.has(req.adminRole);
    const s = settingsRes.data || {};
    res.json({
      settings: mapStoreSettings(s),
      categories: allCats.map((c) => mapCategory(c, c.id === 'all' ? allProds.length : (countByCat[c.id] || 0))),
      products: allProds.map((p) => mapProduct(p, canViewCost)),
      addons: addonRes.data || [],
    });
  } catch (err) {
    console.error('GET /api/admin/menu error:', err);
    res.status(500).json({ error: 'Gagal memuat menu admin dari database' });
  }
});

// 2. Tables API (Public Read + Owner/Admin Dynamic Management)
function normalizeTableNumber(raw) {
  let s = String(raw ?? '').trim();
  s = s.replace(/^meja\s*/i, '').trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) {
    const n = parseInt(s, 10);
    if (!Number.isFinite(n) || n < 1 || n > 9999) return null;
    return String(n).padStart(2, '0');
  }
  const upper = s.toUpperCase().replace(/\s+/g, '-');
  if (!/^[A-Z0-9][A-Z0-9_-]{0,15}$/.test(upper)) return null;
  if (upper === '00' || upper === 'TAKE-AWAY' || upper === 'TAKEAWAY') return null;
  return upper;
}

function mapCafeTable(row) {
  return {
    number: row.number,
    name: row.name || `Meja ${row.number}`,
    label: row.label || '',
    status: row.status || 'available',
    isActive: row.is_active !== false,
    createdAt: row.created_at || null,
  };
}

function sortCafeTables(list) {
  return [...list].sort((a, b) => {
    const aNum = /^\d+$/.test(a.number);
    const bNum = /^\d+$/.test(b.number);
    if (aNum && bNum) return parseInt(a.number, 10) - parseInt(b.number, 10);
    if (aNum) return -1;
    if (bNum) return 1;
    return a.number.localeCompare(b.number, undefined, { numeric: true, sensitivity: 'base' });
  });
}

app.get('/api/tables', async (req, res) => {
  try {
    let query = supabase.from('cafe_tables').select('*');
    if (req.query.activeOnly === 'true') {
      query = query.eq('is_active', true);
    }
    const { data, error } = await query;
    if (error) throw error;
    const mapped = sortCafeTables((data || []).map(mapCafeTable));
    res.json(mapped);
  } catch (err) {
    console.error('GET /api/tables error:', err);
    res.status(500).json({ error: 'Gagal memuat daftar meja' });
  }
});

app.post('/api/tables', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const num = normalizeTableNumber(req.body?.number);
    if (!num) {
      return res.status(400).json({
        error: 'Nomor meja tidak valid. Gunakan angka (misal 13) atau kode huruf-angka (misal VIP-1, maksimal 16 karakter).',
      });
    }
    const label = String(req.body?.label || '').trim().slice(0, 60);
    const isActive = req.body?.isActive !== false;

    const { data: existing, error: dupErr } = await req.db
      .from('cafe_tables')
      .select('number')
      .eq('number', num)
      .maybeSingle();
    if (dupErr) throw dupErr;
    if (existing) {
      return res.status(409).json({ error: `Meja ${num} sudah terdaftar.` });
    }

    const insertPayload = {
      number: num,
      name: `Meja ${num}`,
      label,
      status: 'available',
      is_active: isActive,
    };

    const { data, error } = await req.db
      .from('cafe_tables')
      .insert(insertPayload)
      .select('*')
      .single();
    if (error) throw error;

    const mapped = mapCafeTable(data);
    broadcastEvent('tables_updated', { reason: 'created', number: mapped.number });

    await logStaffActivity(req.authClient, {
      action: 'table_created',
      category: 'system',
      description: `Menambahkan Meja ${mapped.number}${mapped.label ? ` (${mapped.label})` : ''}${mapped.isActive ? '' : ' [Nonaktif]'}`,
      entityType: 'cafe_table',
      entityId: mapped.number,
      newValues: { number: mapped.number, label: mapped.label, isActive: mapped.isActive },
    });

    res.status(201).json(mapped);
  } catch (err) {
    console.error('POST /api/tables error:', err);
    res.status(500).json({ error: 'Gagal menambahkan meja baru' });
  }
});

app.post('/api/tables/bulk', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const startNumber = parseInt(req.body?.startNumber, 10);
    const count = parseInt(req.body?.count, 10);
    const label = String(req.body?.label || '').trim().slice(0, 60);
    const isActive = req.body?.isActive !== false;

    if (!Number.isFinite(startNumber) || startNumber < 1 || startNumber > 999) {
      return res.status(400).json({ error: 'Nomor awal meja harus antara 1 sampai 999.' });
    }
    if (!Number.isFinite(count) || count < 1 || count > 50) {
      return res.status(400).json({ error: 'Jumlah meja sekaligus harus antara 1 sampai 50.' });
    }

    const candidateNumbers = [];
    for (let i = 0; i < count; i++) {
      const n = startNumber + i;
      if (n > 9999) break;
      candidateNumbers.push(String(n).padStart(2, '0'));
    }

    const { data: existingRows, error: exErr } = await req.db
      .from('cafe_tables')
      .select('number')
      .in('number', candidateNumbers);
    if (exErr) throw exErr;

    const existingSet = new Set((existingRows || []).map((r) => r.number));
    const skipped = candidateNumbers.filter((n) => existingSet.has(n));
    const toCreate = candidateNumbers.filter((n) => !existingSet.has(n));

    if (!toCreate.length) {
      return res.status(409).json({
        error: `Semua nomor meja (${candidateNumbers[0]}–${candidateNumbers[candidateNumbers.length - 1]}) sudah terdaftar.`,
        skipped,
      });
    }

    const insertRows = toCreate.map((num) => ({
      number: num,
      name: `Meja ${num}`,
      label,
      status: 'available',
      is_active: isActive,
    }));

    const { data, error } = await req.db
      .from('cafe_tables')
      .insert(insertRows)
      .select('*');
    if (error) throw error;

    const created = sortCafeTables((data || []).map(mapCafeTable));
    broadcastEvent('tables_updated', {
      reason: 'bulk_created',
      numbers: created.map((t) => t.number),
    });

    await logStaffActivity(req.authClient, {
      action: 'table_bulk_created',
      category: 'system',
      description: `Menambahkan ${created.length} meja sekaligus (Meja ${created[0].number}–${created[created.length - 1].number})${label ? ` • Area: ${label}` : ''}`,
      entityType: 'cafe_table',
      entityId: `${created[0].number}-${created[created.length - 1].number}`,
      newValues: {
        created: created.map((t) => t.number),
        skipped,
        label,
        isActive,
      },
    });

    res.status(201).json({ created, skipped });
  } catch (err) {
    console.error('POST /api/tables/bulk error:', err);
    res.status(500).json({ error: 'Gagal menambahkan meja sekaligus' });
  }
});

app.patch('/api/tables/:number', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const rawNum = decodeURIComponent(req.params.number || '').trim();
    if (!rawNum) {
      return res.status(400).json({ error: 'Nomor meja tidak valid' });
    }

    const { data: prev, error: fetchErr } = await req.db
      .from('cafe_tables')
      .select('*')
      .eq('number', rawNum)
      .maybeSingle();
    if (fetchErr) throw fetchErr;
    if (!prev) {
      return res.status(404).json({ error: `Meja ${rawNum} tidak ditemukan.` });
    }

    const updates = {};
    if (req.body?.label !== undefined) {
      updates.label = String(req.body.label || '').trim().slice(0, 60);
    }
    if (req.body?.isActive !== undefined) {
      updates.is_active = Boolean(req.body.isActive);
    }

    if (Object.keys(updates).length === 0) {
      return res.json(mapCafeTable(prev));
    }

    const { data, error } = await req.db
      .from('cafe_tables')
      .update(updates)
      .eq('number', rawNum)
      .select('*')
      .single();
    if (error) throw error;

    const mapped = mapCafeTable(data);
    broadcastEvent('tables_updated', { reason: 'updated', number: mapped.number });

    const statusChanged =
      updates.is_active !== undefined && updates.is_active !== (prev.is_active !== false);
    await logStaffActivity(req.authClient, {
      action: statusChanged ? 'table_status_changed' : 'table_updated',
      category: 'system',
      description: statusChanged
        ? `${mapped.isActive ? 'Mengaktifkan' : 'Menonaktifkan'} Meja ${mapped.number}${mapped.label ? ` (${mapped.label})` : ''}`
        : `Memperbarui info Meja ${mapped.number}${mapped.label ? ` (${mapped.label})` : ''}`,
      entityType: 'cafe_table',
      entityId: mapped.number,
      oldValues: { label: prev.label || '', isActive: prev.is_active !== false },
      newValues: { label: mapped.label, isActive: mapped.isActive },
    });

    res.json(mapped);
  } catch (err) {
    console.error('PATCH /api/tables/:number error:', err);
    res.status(500).json({ error: 'Gagal memperbarui meja' });
  }
});

app.delete('/api/tables/:number', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const rawNum = decodeURIComponent(req.params.number || '').trim();
    if (!rawNum) {
      return res.status(400).json({ error: 'Nomor meja tidak valid' });
    }

    const { data: prev, error: fetchErr } = await req.db
      .from('cafe_tables')
      .select('*')
      .eq('number', rawNum)
      .maybeSingle();
    if (fetchErr) throw fetchErr;
    if (!prev) {
      return res.status(404).json({ error: `Meja ${rawNum} tidak ditemukan.` });
    }

    // Proteksi aman: cegah hapus jika masih ada pesanan aktif pada meja ini
    const { count: activeCount, error: activeErr } = await req.db
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('table_number', rawNum)
      .not('status', 'in', '(completed,cancelled)');
    if (activeErr) throw activeErr;

    if ((activeCount || 0) > 0) {
      return res.status(409).json({
        error: `Meja ${rawNum} masih memiliki ${activeCount} pesanan aktif. Selesaikan pesanan terlebih dahulu sebelum menghapus meja.`,
      });
    }

    const { error: delErr } = await req.db
      .from('cafe_tables')
      .delete()
      .eq('number', rawNum);
    if (delErr) throw delErr;

    broadcastEvent('tables_updated', { reason: 'deleted', number: rawNum });

    await logStaffActivity(req.authClient, {
      action: 'table_deleted',
      category: 'system',
      description: `Menghapus Meja ${rawNum}${prev.label ? ` (${prev.label})` : ''} (riwayat pesanan tetap tersimpan)`,
      entityType: 'cafe_table',
      entityId: rawNum,
      oldValues: { number: prev.number, label: prev.label || '', isActive: prev.is_active !== false },
    });

    res.json({ deleted: true, number: rawNum });
  } catch (err) {
    console.error('DELETE /api/tables/:number error:', err);
    res.status(500).json({ error: 'Gagal menghapus meja' });
  }
});

// 3. Orders API
// Public ONLY when ?table=XX is passed (for customer table order history);
// Otherwise requires Admin auth.
app.get('/api/orders', async (req, res, next) => {
  const { status, table, ids } = req.query;

  // Public customer lookup: strictly scoped to explicit order IDs owned by the device
  if (ids !== undefined) {
    try {
      const idList = String(ids)
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
        .slice(0, 20);

      if (!idList.length) {
        return res.json([]);
      }

      const tableNum = table ? String(table).padStart(2, '0') : null;
      const { data, error } = await supabase.rpc('get_orders_by_ids', {
        order_ids: idList,
        p_table_number: tableNum,
      });
      if (error) throw error;
      let rows = data || [];
      if (status) rows = rows.filter((row) => row.status === status);
      return res.json(rows.map(mapOrder));
    } catch (err) {
      console.error('GET /api/orders?ids error:', err);
      return res.status(500).json({ error: 'Gagal memuat riwayat pesanan' });
    }
  }

  // Full orders list (or unfiltered table lookup) is restricted to authenticated admins
  return requireAdmin(req, res, async () => {
    try {
      let query = req.db.from('orders').select('*').order('created_at', { ascending: false });
      if (table) {
        const tableNum = String(table).padStart(2, '0');
        query = query.eq('table_number', tableNum);
      }
      if (status) query = query.eq('status', status);
      const { data, error } = await query;
      if (error) throw error;
      res.json((data || []).map(mapOrder));
    } catch (err) {
      console.error('GET /api/orders error:', err);
      res.status(500).json({ error: 'Gagal memuat pesanan' });
    }
  });
});

app.get('/api/orders/:id', async (req, res) => {
  try {
    const { data, error } = await supabase.rpc('get_orders_by_ids', {
      order_ids: [req.params.id],
      p_table_number: null,
    });
    if (error) throw error;
    const order = Array.isArray(data) ? data[0] : null;
    if (!order) return res.status(404).json({ error: 'Order not found' });
    res.json(mapOrder(order));
  } catch (err) {
    console.error('GET /api/orders/:id error:', err);
    res.status(500).json({ error: 'Gagal memuat detail pesanan' });
  }
});

app.post('/api/orders', async (req, res) => {
  try {
    const { table, customerName, items, orderType, paymentMethod } = req.body;

    if (!items || !items.length) {
      return res.status(400).json({ error: 'Keranjang belanja kosong' });
    }

    // Generate next order ID
    const { count } = await supabase
      .from('orders')
      .select('id', { count: 'exact', head: true });
    const seq = (count || 0) + 101;
    const randSuffix = crypto.randomBytes(2).toString('hex').toUpperCase();
    const orderId = `DOR-${seq}${randSuffix}`;

    const now = new Date();
    const wibTime = new Date(now.getTime() + 7 * 60 * 60 * 1000);
    const hours = String(wibTime.getUTCHours()).padStart(2, '0');
    const minutes = String(wibTime.getUTCMinutes()).padStart(2, '0');
    const timeString = `${hours}:${minutes} WIB`;

    let subtotal = 0;
    const requestedQtyById = {};
    const processedItems = items.map((item) => {
      const qty = Math.max(1, parseInt(item.quantity, 10) || 1);
      const itemSubtotal =
        (item.price || 0) * qty +
        (item.addonsTotal || 0) * qty;
      subtotal += itemSubtotal;
      if (item.productId != null && /^\d+$/.test(String(item.productId))) {
        const pid = String(item.productId);
        requestedQtyById[pid] = (requestedQtyById[pid] || 0) + qty;
      }
      return {
        productId: item.productId,
        name: item.name,
        price: item.price,
        quantity: qty,
        temperature: item.temperature || '-',
        sugar: item.sugar || '-',
        addons: item.addons || [],
        notes: item.notes || '',
        subtotal: itemSubtotal,
      };
    });

    // Validasi ketersediaan, status kategori aktif, & kecukupan stok produk sebelum membuat pesanan
    const productIdsToCheck = Object.keys(requestedQtyById).map((id) => Number(id));
    if (productIdsToCheck.length > 0) {
      const [prodCheckRes, catCheckRes] = await Promise.all([
        supabase
          .from('products')
          .select('id, name, category, stock, is_available, cost_price, station')
          .in('id', productIdsToCheck),
        supabase.from('categories').select('id, name, is_active'),
      ]);

      if (prodCheckRes.error) throw prodCheckRes.error;
      if (catCheckRes.error) throw catCheckRes.error;

      const prodById = Object.fromEntries((prodCheckRes.data || []).map((p) => [String(p.id), p]));
      const catById = Object.fromEntries((catCheckRes.data || []).map((c) => [c.id, c]));

      for (const [pid, reqQty] of Object.entries(requestedQtyById)) {
        const prod = prodById[pid];
        if (!prod) continue;
        const cat = catById[prod.category];
        if (cat && cat.is_active === false) {
          return res.status(400).json({
            error: `Kategori "${cat.name}" untuk menu "${prod.name}" sedang dinonaktifkan.`,
          });
        }
        const currentStock = Number(prod.stock ?? 0);
        if (prod.is_available === false || currentStock <= 0) {
          return res.status(400).json({
            error: `Menu "${prod.name}" sedang habis atau tidak tersedia.`,
          });
        }
        if (reqQty > currentStock) {
          return res.status(400).json({
            error: `Stok "${prod.name}" tidak mencukupi (tersisa ${currentStock}, diminta ${reqQty}).`,
          });
        }
      }

      // Snapshot Harga Modal (HPP) & Station Pembuatan (bar/kitchen) saat transaksi dibuat
      processedItems.forEach((item) => {
        if (item.productId != null && prodById[String(item.productId)]) {
          const prod = prodById[String(item.productId)];
          item.costPrice = Number(prod.cost_price || 0);
          item.station = prod.station === 'kitchen' ? 'kitchen' : 'bar';
        }
      });
    }

    // Ambil konfigurasi pajak & tarif layanan dinamis dari store_settings
    const { data: settingsRow } = await supabase
      .from('store_settings')
      .select('tax_percent, service_percent')
      .eq('id', 'default')
      .maybeSingle();
    const taxPercent = settingsRow && settingsRow.tax_percent !== null && settingsRow.tax_percent !== undefined
      ? Math.max(0, Number(settingsRow.tax_percent))
      : 10;
    const servicePercent = settingsRow && settingsRow.service_percent !== null && settingsRow.service_percent !== undefined
      ? Math.max(0, Number(settingsRow.service_percent))
      : 0;

    const tax = Math.round(subtotal * (taxPercent / 100));
    const serviceFee = Math.round(subtotal * (servicePercent / 100));
    const total = subtotal + tax + serviceFee;
    const tableNumber = table ? String(table).padStart(2, '0') : '00';

    // Validasi meja terdaftar & aktif untuk pemesanan di meja
    if (table && tableNumber !== '00' && tableNumber !== 'Take Away') {
      const { data: tableInfo, error: tableErr } = await supabase
        .from('cafe_tables')
        .select('number, is_active')
        .eq('number', tableNumber)
        .maybeSingle();
      if (tableErr) {
        console.error('Table validation error:', tableErr);
        return res.status(500).json({ error: 'Gagal memvalidasi nomor meja' });
      }
      if (!tableInfo) {
        return res.status(400).json({
          error: `Meja ${tableNumber} tidak terdaftar. Silakan scan ulang QR code di meja atau hubungi kasir.`,
        });
      }
      if (tableInfo.is_active === false) {
        return res.status(400).json({
          error: `Meja ${tableNumber} sedang tidak aktif. Silakan hubungi kasir atau pindah ke meja lain.`,
        });
      }
    }

    const paymentStatus = String(paymentMethod || '').toUpperCase().includes('QRIS')
      ? 'paid'
      : req.body.paymentStatus || 'unpaid';

    const insertRow = {
      id: orderId,
      table_number: tableNumber,
      customer_name: customerName || 'Tamu',
      order_type: orderType || 'Dine In',
      items: processedItems,
      subtotal,
      tax,
      service_fee: serviceFee,
      tax_percent: taxPercent,
      service_percent: servicePercent,
      total,
      special_instructions: req.body.specialInstructions || '',
      status: 'pending',
      payment_status: paymentStatus,
      payment_method: paymentMethod || 'Cash',
      stock_deducted: false,
      time_string: timeString,
      created_at: now.toISOString(),
    };

    let { error } = await supabase
      .from('orders')
      .insert(insertRow);

    // Fallback aman jika kolom service_fee / tax_percent / service_percent belum dimigrasi di database
    if (error && (error.code === '42703' || error.code === 'PGRST204' || /service_fee|tax_percent|service_percent/i.test(String(error.message || '')))) {
      console.warn('orders missing optional fee columns, retrying insert without them:', error.message);
      const { service_fee, tax_percent, service_percent, ...legacyRow } = insertRow;
      const retry = await supabase.from('orders').insert(legacyRow);
      error = retry.error;
    }

    if (error) throw error;

    // Jika langsung terbayar (mis. QRIS Instan), kurangi stok secara atomik & idempoten
    if (paymentStatus === 'paid') {
      const { data: deductRes, error: deductErr } = await supabase.rpc('deduct_order_stock', {
        p_order_id: orderId,
      });
      if (deductErr) {
        console.error('deduct_order_stock error on POST /api/orders:', deductErr);
      } else if (deductRes?.deducted) {
        broadcastEvent('menu_updated', { reason: 'order_paid', orderId });
      }
    }

    if (table && tableNumber !== '00') {
      await supabase
        .from('cafe_tables')
        .update({ status: 'occupied' })
        .eq('number', tableNumber);
    }

    const mapped = mapOrder(insertRow);
    broadcastEvent('new_order', mapped);

    // Log POS order creation ONLY when created by an authenticated staff member (never spoofed from customer)
    const staffCtx = await resolveOptionalStaff(req);
    if (staffCtx) {
      const totalItemCount = processedItems.reduce((sum, it) => sum + Number(it.quantity || 1), 0);
      const tableLabel = tableNumber === '00' ? 'Walk-In' : `Meja ${tableNumber}`;
      await logStaffActivity(staffCtx.authClient, {
        action: 'order_created',
        category: 'pos',
        description: `Membuat transaksi POS ${orderId} (${insertRow.customer_name}, ${tableLabel}, ${totalItemCount} item, ${formatRupiahLog(total)})`,
        entityType: 'order',
        entityId: orderId,
        newValues: {
          order_id: orderId,
          customer_name: insertRow.customer_name,
          table: tableLabel,
          order_type: insertRow.order_type,
          item_count: totalItemCount,
          items_summary: processedItems.map((it) => `${it.name} x${it.quantity}`).join(', '),
          total,
          payment_method: insertRow.payment_method,
          payment_status: paymentStatus,
        },
      });
    }

    res.status(201).json(mapped);
  } catch (err) {
    console.error('POST /api/orders error:', err);
    res.status(500).json({ error: 'Gagal menyimpan pesanan' });
  }
});

// Update order status (Admin only)
app.patch('/api/orders/:id/status', requireAdmin, async (req, res) => {
  try {
    const { status } = req.body;
    if (!status) return res.status(400).json({ error: 'Status is required' });

    const { data: prevOrder, error: prevErr } = await req.db
      .from('orders')
      .select('id, status, customer_name, table_number, total')
      .eq('id', req.params.id)
      .maybeSingle();

    if (prevErr) throw prevErr;
    if (!prevOrder) return res.status(404).json({ error: 'Order not found' });

    const { data: order, error } = await req.db
      .from('orders')
      .update({ status })
      .eq('id', req.params.id)
      .select()
      .maybeSingle();

    if (error) throw error;
    if (!order) return res.status(404).json({ error: 'Order not found' });

    if (status === 'completed' && order.table_number !== '00') {
      const { data: activeOrders } = await req.db
        .from('orders')
        .select('id')
        .eq('table_number', order.table_number)
        .not('status', 'in', '(completed,cancelled)');

      if (!activeOrders || activeOrders.length === 0) {
        await req.db
          .from('cafe_tables')
          .update({ status: 'available' })
          .eq('number', order.table_number);
      }
    }

    const mapped = mapOrder(order);
    broadcastEvent('order_updated', mapped);

    if (prevOrder.status !== status) {
      const prevLabel = ORDER_STATUS_LABELS[prevOrder.status] || prevOrder.status;
      const nextLabel = ORDER_STATUS_LABELS[status] || status;
      const isCancelled = status === 'cancelled';
      await logStaffActivity(req.authClient, {
        action: isCancelled ? 'order_cancelled' : 'order_status_changed',
        category: 'pos',
        description: isCancelled
          ? `Membatalkan transaksi ${order.id} (${order.customer_name || 'Tamu'}, ${formatRupiahLog(order.total)})`
          : `Mengubah status pesanan ${order.id} (${order.customer_name || 'Tamu'}) dari ${prevLabel} menjadi ${nextLabel}`,
        entityType: 'order',
        entityId: order.id,
        oldValues: { status: prevOrder.status },
        newValues: { status },
      });
    }

    res.json(mapped);
  } catch (err) {
    console.error('PATCH /api/orders/:id/status error:', err);
    res.status(500).json({ error: 'Gagal memperbarui status pesanan' });
  }
});

// Process Payment (Admin only)
app.post('/api/orders/:id/pay', requireAdmin, async (req, res) => {
  try {
    const { data: existing, error: fetchErr } = await req.db
      .from('orders')
      .select('*')
      .eq('id', req.params.id)
      .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!existing) return res.status(404).json({ error: 'Order not found' });

    const { paymentMethod, amountPaid } = req.body;
    const paidAmount = Number(amountPaid) || existing.total;
    const change = Math.max(0, paidAmount - existing.total);

    const { data: updated, error } = await req.db
      .from('orders')
      .update({
        payment_status: 'paid',
        payment_method: paymentMethod || 'Cash',
        amount_paid: paidAmount,
        change,
        paid_at: new Date().toISOString(),
      })
      .eq('id', req.params.id)
      .select()
      .single();

    if (error) throw error;

    // Kurangi stok secara atomik & idempoten (dijamin tidak berkurang 2x meski dipanggil ulang)
    const { data: deductRes, error: deductErr } = await req.db.rpc('deduct_order_stock', {
      p_order_id: req.params.id,
    });
    if (deductErr) {
      console.error('deduct_order_stock error on /pay:', deductErr);
    } else if (deductRes?.deducted) {
      broadcastEvent('menu_updated', { reason: 'order_paid', orderId: req.params.id });
    }

    const mapped = mapOrder(updated);
    broadcastEvent('order_paid', mapped);

    await logStaffActivity(req.authClient, {
      action: 'order_paid',
      category: 'pos',
      description: `Memproses pembayaran transaksi ${updated.id} (${updated.customer_name || 'Tamu'}) sebesar ${formatRupiahLog(updated.total)} via ${updated.payment_method}`,
      entityType: 'order',
      entityId: updated.id,
      oldValues: {
        payment_status: existing.payment_status || 'unpaid',
      },
      newValues: {
        payment_status: 'paid',
        payment_method: updated.payment_method,
        total: Number(updated.total || 0),
        amount_paid: paidAmount,
        change,
      },
    });

    res.json(mapped);
  } catch (err) {
    console.error('POST /api/orders/:id/pay error:', err);
    res.status(500).json({ error: 'Gagal memproses pembayaran' });
  }
});

// Upload Product Image to Supabase Storage (Admin only)
app.post('/api/products/upload-image', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const { dataUrl, fileName } = req.body || {};
    if (!dataUrl || typeof dataUrl !== 'string') {
      return res.status(400).json({ error: 'File gambar tidak ditemukan' });
    }

    const match = dataUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,(.+)$/i);
    if (!match) {
      return res.status(400).json({ error: 'Format gambar harus JPG, PNG, WEBP, atau GIF' });
    }

    const mimeType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length > 5 * 1024 * 1024) {
      return res.status(400).json({ error: 'Ukuran gambar maksimal 5 MB' });
    }

    const extMap = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
    const ext = extMap[mimeType] || 'jpg';
    const safeBase = String(fileName || 'menu')
      .replace(/\.[^/.]+$/, '')
      .replace(/[^a-zA-Z0-9_-]/g, '-')
      .slice(0, 40) || 'menu';
    const storagePath = `products/${Date.now()}-${safeBase}-${crypto.randomBytes(3).toString('hex')}.${ext}`;

    const { error: uploadErr } = await req.db.storage
      .from('menu-images')
      .upload(storagePath, buffer, {
        contentType: mimeType,
        upsert: true,
      });

    if (uploadErr) throw uploadErr;

    const { data: pubData } = req.db.storage.from('menu-images').getPublicUrl(storagePath);
    res.json({ url: pubData.publicUrl, path: storagePath });
  } catch (err) {
    console.error('POST /api/products/upload-image error:', err);
    res.status(500).json({ error: 'Gagal mengunggah foto produk: ' + (err.message || 'error') });
  }
});

// Helper validasi input produk
function validateProductPayload(body, isUpdate = false) {
  const name = String(body.name || '').trim();
  const category = String(body.category || '').trim();
  const price = Number(body.price);
  const costPrice =
    body.costPrice !== undefined && body.costPrice !== ''
      ? Number(body.costPrice)
      : (isUpdate ? undefined : 0);
  const stock = body.stock !== undefined && body.stock !== '' ? Number(body.stock) : (isUpdate ? undefined : 25);
  const lowStockThreshold =
    body.lowStockThreshold !== undefined && body.lowStockThreshold !== ''
      ? Number(body.lowStockThreshold)
      : (isUpdate ? undefined : 5);

  if (!name) return { error: 'Nama menu wajib diisi' };
  if (!category) return { error: 'Kategori menu wajib dipilih' };
  if (!Number.isFinite(price) || price < 0 || !Number.isInteger(price)) {
    return { error: 'Harga jual harus berupa angka bulat valid (minimal 0)' };
  }
  if (costPrice !== undefined && (!Number.isFinite(costPrice) || costPrice < 0 || !Number.isInteger(costPrice))) {
    return { error: 'Harga modal (HPP) harus berupa angka bulat minimal 0' };
  }
  if (stock !== undefined && (!Number.isFinite(stock) || stock < 0 || !Number.isInteger(stock))) {
    return { error: 'Jumlah stok harus berupa angka bulat minimal 0' };
  }
  if (
    lowStockThreshold !== undefined &&
    (!Number.isFinite(lowStockThreshold) || lowStockThreshold < 0 || !Number.isInteger(lowStockThreshold))
  ) {
    return { error: 'Batas stok menipis harus berupa angka bulat minimal 0' };
  }

  const updateObj = {
    name,
    category,
    price,
    description: String(body.description || '').trim(),
    badge: String(body.badge || '').trim(),
    image: String(body.image || '').trim(),
  };

  if (costPrice !== undefined) updateObj.cost_price = costPrice;
  if (body.isDrink !== undefined) updateObj.is_drink = Boolean(body.isDrink);
  if (body.isAvailable !== undefined) updateObj.is_available = Boolean(body.isAvailable);
  if (stock !== undefined) updateObj.stock = stock;
  if (lowStockThreshold !== undefined) updateObj.low_stock_threshold = lowStockThreshold;

  if (body.station !== undefined && body.station !== '') {
    const st = String(body.station).trim().toLowerCase();
    if (st !== 'bar' && st !== 'kitchen') {
      return { error: 'Station pembuatan harus berupa "bar" atau "kitchen"' };
    }
    updateObj.station = st;
  } else if (!isUpdate) {
    const catLower = category.toLowerCase();
    updateObj.station = (catLower === 'food' || catLower === 'snack') ? 'kitchen' : 'bar';
  }

  if (body.addons !== undefined) {
    if (!Array.isArray(body.addons)) {
      return { error: 'Format daftar add-on tidak valid' };
    }
    const normalizedAddons = [];
    for (let i = 0; i < body.addons.length; i++) {
      const a = body.addons[i];
      const aName = String(a?.name || '').trim().slice(0, 60);
      if (!aName) {
        return { error: `Nama add-on #${i + 1} wajib diisi` };
      }
      const aPrice = Number(a?.price ?? 0);
      if (!Number.isFinite(aPrice) || aPrice < 0 || !Number.isInteger(aPrice)) {
        return { error: `Harga add-on "${aName}" harus berupa angka bulat minimal 0` };
      }
      const aDesc = String(a?.description || '').trim().slice(0, 100);
      normalizedAddons.push({ name: aName, description: aDesc, price: aPrice });
      if (normalizedAddons.length >= 20) break;
    }
    updateObj.addons = normalizedAddons;
  } else if (!isUpdate) {
    updateObj.addons = [];
  }

  return { data: updateObj };
}

// Product Management (Admin only)
app.put('/api/products/:id', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const productId = Number(req.params.id);
    if (!Number.isInteger(productId) || productId <= 0) {
      return res.status(400).json({ error: 'ID produk tidak valid' });
    }

    const validated = validateProductPayload(req.body || {}, true);
    if (validated.error) return res.status(400).json({ error: validated.error });
    const canEditCost = OWNER_ADMIN_ROLES.has(req.adminRole);
    if (!canEditCost) delete validated.data.cost_price;

    // Validasi kategori ada di database & tidak pindah ke kategori nonaktif
    const [existingProdRes, targetCatRes] = await Promise.all([
      req.db.from('products').select('*').eq('id', productId).maybeSingle(),
      req.db.from('categories').select('id, name, is_active').eq('id', validated.data.category).maybeSingle(),
    ]);
    if (existingProdRes.error) throw existingProdRes.error;
    if (!existingProdRes.data) return res.status(404).json({ error: 'Produk tidak ditemukan' });
    if (targetCatRes.error) throw targetCatRes.error;
    if (!targetCatRes.data || targetCatRes.data.id === 'all') {
      return res.status(400).json({ error: 'Kategori yang dipilih tidak ditemukan' });
    }
    if (targetCatRes.data.is_active === false && existingProdRes.data.category !== targetCatRes.data.id) {
      return res.status(400).json({
        error: `Kategori "${targetCatRes.data.name}" sedang nonaktif. Aktifkan kategori atau pilih kategori aktif lainnya.`,
      });
    }

    const prev = existingProdRes.data;

    const { data, error } = await req.db
      .from('products')
      .update(validated.data)
      .eq('id', productId)
      .select()
      .maybeSingle();

    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Produk tidak ditemukan' });

    const mapped = mapProduct(data, canEditCost);
    broadcastEvent('menu_updated', { reason: 'product_edited', productId: mapped.id });

    // Compute exact diff for single, non-duplicated activity log
    const trackedFields = ['name', 'category', 'station', 'price', 'cost_price', 'addons', 'stock', 'low_stock_threshold', 'is_available', 'badge', 'description', 'image'];
    const oldValues = {};
    const newValues = {};
    const changedFields = [];
    for (const key of trackedFields) {
      const oldVal = prev[key] ?? null;
      const newVal = data[key] ?? null;
      const isDifferent = key === 'addons'
        ? JSON.stringify(normalizeProductAddons(oldVal)) !== JSON.stringify(normalizeProductAddons(newVal))
        : oldVal !== newVal;
      if (isDifferent) {
        oldValues[key] = key === 'addons' ? `${normalizeProductAddons(oldVal).length} add-on` : oldVal;
        newValues[key] = key === 'addons' ? `${normalizeProductAddons(newVal).length} add-on` : newVal;
        changedFields.push(key);
      }
    }

    if (changedFields.length > 0) {
      let action = 'menu_updated';
      let description = `Memperbarui menu "${data.name}"`;
      if (changedFields.length === 1 && changedFields[0] === 'price') {
        action = 'menu_price_changed';
        description = `Mengubah harga menu "${data.name}" dari ${formatRupiahLog(prev.price)} menjadi ${formatRupiahLog(data.price)}`;
      } else if (changedFields.every((f) => f === 'stock' || f === 'low_stock_threshold')) {
        action = 'menu_stock_changed';
        const deltaVal = Number(data.stock ?? 0) - Number(prev.stock ?? 0);
        newValues.delta = deltaVal;
        description = `Mengubah stok menu "${data.name}" dari ${Number(prev.stock ?? 0)} menjadi ${Number(data.stock ?? 0)} (${deltaVal >= 0 ? '+' : ''}${deltaVal})`;
      } else if (changedFields.length === 1 && changedFields[0] === 'is_available') {
        action = 'menu_availability_changed';
        description = `${data.is_available ? 'Mengaktifkan' : 'Menonaktifkan'} ketersediaan menu "${data.name}"`;
      } else {
        if (changedFields.includes('stock')) {
          newValues.delta = Number(data.stock ?? 0) - Number(prev.stock ?? 0);
        }
        description = `Mengedit detail menu "${data.name}" (${changedFields.join(', ')})`;
      }

      oldValues.menu_name = prev.name;
      newValues.menu_name = data.name;

      await logStaffActivity(req.authClient, {
        action,
        category: 'menu',
        description,
        entityType: 'product',
        entityId: String(data.id),
        oldValues,
        newValues,
      });
    }

    res.json(mapped);
  } catch (err) {
    console.error('PUT /api/products/:id error:', err);
    res.status(500).json({ error: 'Gagal memperbarui menu' });
  }
});

// Quick Stock Update (Admin only) — supports exact { stock } or relative { delta }
app.patch('/api/products/:id/stock', requireAdmin, async (req, res) => {
  try {
    const productId = Number(req.params.id);
    if (!Number.isInteger(productId) || productId <= 0) {
      return res.status(400).json({ error: 'ID produk tidak valid' });
    }

    const { data: existing, error: fetchErr } = await req.db
      .from('products')
      .select('*')
      .eq('id', productId)
      .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!existing) return res.status(404).json({ error: 'Produk tidak ditemukan' });

    const { stock, delta, lowStockThreshold, isAvailable } = req.body || {};
    let nextStock = Number(existing.stock ?? 0);

    if (stock !== undefined && stock !== null && stock !== '') {
      const parsed = Number(stock);
      if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 0) {
        return res.status(400).json({ error: 'Jumlah stok tidak boleh negatif dan harus angka bulat' });
      }
      nextStock = parsed;
    } else if (delta !== undefined && delta !== null && delta !== '') {
      const parsedDelta = Number(delta);
      if (!Number.isFinite(parsedDelta) || !Number.isInteger(parsedDelta)) {
        return res.status(400).json({ error: 'Perubahan stok (delta) harus berupa angka bulat' });
      }
      nextStock = Math.max(0, nextStock + parsedDelta);
    }

    const patchObj = { stock: nextStock };
    if (lowStockThreshold !== undefined && lowStockThreshold !== '') {
      const parsedThr = Number(lowStockThreshold);
      if (!Number.isFinite(parsedThr) || !Number.isInteger(parsedThr) || parsedThr < 0) {
        return res.status(400).json({ error: 'Batas stok menipis harus angka bulat >= 0' });
      }
      patchObj.low_stock_threshold = parsedThr;
    }
    if (isAvailable !== undefined) {
      patchObj.is_available = Boolean(isAvailable);
    }

    const { data: updated, error: updateErr } = await req.db
      .from('products')
      .update(patchObj)
      .eq('id', productId)
      .select()
      .single();

    if (updateErr) throw updateErr;

    const mapped = mapProduct(updated, OWNER_ADMIN_ROLES.has(req.adminRole));
    broadcastEvent('menu_updated', { reason: 'stock_updated', productId: mapped.id, stock: mapped.stock });

    const oldStock = Number(existing.stock ?? 0);
    const newStock = Number(updated.stock ?? 0);
    const stockChanged = oldStock !== newStock;
    const availChanged = Boolean(existing.is_available !== false) !== Boolean(updated.is_available !== false);
    const thrChanged = Number(existing.low_stock_threshold ?? 5) !== Number(updated.low_stock_threshold ?? 5);

    if (stockChanged || availChanged || thrChanged) {
      const deltaVal = newStock - oldStock;
      const oldValues = { menu_name: existing.name };
      const newValues = { menu_name: updated.name };
      if (stockChanged || !availChanged) {
        oldValues.stock = oldStock;
        newValues.stock = newStock;
        newValues.delta = deltaVal;
      }
      if (availChanged) {
        oldValues.is_available = existing.is_available !== false;
        newValues.is_available = updated.is_available !== false;
      }
      if (thrChanged) {
        oldValues.low_stock_threshold = Number(existing.low_stock_threshold ?? 5);
        newValues.low_stock_threshold = Number(updated.low_stock_threshold ?? 5);
      }

      const action = !stockChanged && !thrChanged && availChanged ? 'menu_availability_changed' : 'menu_stock_changed';
      const description =
        action === 'menu_availability_changed'
          ? `${updated.is_available !== false ? 'Mengaktifkan' : 'Menonaktifkan'} ketersediaan menu "${updated.name}"`
          : `Mengubah stok "${updated.name}" dari ${oldStock} menjadi ${newStock} (${deltaVal >= 0 ? '+' : ''}${deltaVal})`;

      await logStaffActivity(req.authClient, {
        action,
        category: 'menu',
        description,
        entityType: 'product',
        entityId: String(updated.id),
        oldValues,
        newValues,
      });
    }

    res.json(mapped);
  } catch (err) {
    console.error('PATCH /api/products/:id/stock error:', err);
    res.status(500).json({ error: 'Gagal memperbarui stok menu' });
  }
});

app.post('/api/products', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const { id } = req.body || {};
    const validated = validateProductPayload(req.body || {}, Boolean(id));
    if (validated.error) return res.status(400).json({ error: validated.error });
    const canEditCost = OWNER_ADMIN_ROLES.has(req.adminRole);
    if (!canEditCost) delete validated.data.cost_price;

    if (id) {
      const { data: prev } = await req.db.from('products').select('*').eq('id', Number(id)).maybeSingle();
      const { data, error } = await req.db
        .from('products')
        .update(validated.data)
        .eq('id', Number(id))
        .select()
        .single();

      if (error) throw error;
      const mapped = mapProduct(data, canEditCost);
      broadcastEvent('menu_updated', { reason: 'product_edited', productId: mapped.id });
      await logStaffActivity(req.authClient, {
        action: 'menu_updated',
        category: 'menu',
        description: `Mengedit menu "${data.name}"`,
        entityType: 'product',
        entityId: String(data.id),
        oldValues: prev ? { name: prev.name, price: prev.price, stock: prev.stock, category: prev.category } : null,
        newValues: { name: data.name, price: data.price, stock: data.stock, category: data.category },
      });
      return res.json(mapped);
    }

    // Validasi kategori untuk menu baru harus ada & berstatus aktif
    const { data: catCheck, error: catCheckErr } = await req.db
      .from('categories')
      .select('id, name, is_active')
      .eq('id', validated.data.category)
      .maybeSingle();
    if (catCheckErr) throw catCheckErr;
    if (!catCheck || catCheck.id === 'all') {
      return res.status(400).json({ error: 'Kategori menu tidak valid' });
    }
    if (catCheck.is_active === false) {
      return res.status(400).json({
        error: `Kategori "${catCheck.name}" sedang nonaktif dan tidak bisa dipilih untuk menu baru.`,
      });
    }

    const insertObj = {
      ...validated.data,
      is_drink: req.body.isDrink !== undefined ? Boolean(req.body.isDrink) : !['snack', 'food', 'additional'].includes(validated.data.category),
      is_available: req.body.isAvailable !== undefined ? Boolean(req.body.isAvailable) : true,
      stock: validated.data.stock !== undefined ? validated.data.stock : 25,
      low_stock_threshold: validated.data.low_stock_threshold !== undefined ? validated.data.low_stock_threshold : 5,
      image: validated.data.image || 'https://images.unsplash.com/photo-1514432324607-a09d9b4aefdd?w=400',
    };

    const { data, error } = await req.db
      .from('products')
      .insert(insertObj)
      .select()
      .single();

    if (error) throw error;
    const mapped = mapProduct(data, canEditCost);
    broadcastEvent('menu_updated', { reason: 'product_created', productId: mapped.id });

    await logStaffActivity(req.authClient, {
      action: 'menu_created',
      category: 'menu',
      description: `Menambahkan menu baru "${data.name}" (${catCheck.name}, ${formatRupiahLog(data.price)}, stok ${data.stock})`,
      entityType: 'product',
      entityId: String(data.id),
      newValues: {
        name: data.name,
        category: catCheck.name,
        price: Number(data.price || 0),
        stock: Number(data.stock || 0),
        is_available: data.is_available !== false,
      },
    });

    res.status(201).json(mapped);
  } catch (err) {
    console.error('POST /api/products error:', err);
    res.status(500).json({ error: 'Gagal menyimpan produk' });
  }
});

app.delete('/api/products/:id', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const productId = Number(req.params.id);
    const { data: existing } = await req.db
      .from('products')
      .select('id, name, category, price, stock')
      .eq('id', productId)
      .maybeSingle();

    const { error } = await req.db
      .from('products')
      .delete()
      .eq('id', productId);
    if (error) {
      if (error.code === '23503') {
        return res.status(409).json({
          error: 'Menu ini sudah pernah dipesan dan terikat ke riwayat transaksi. Sebaiknya nonaktifkan saja agar data laporan tetap aman.'
        });
      }
      throw error;
    }

    broadcastEvent('menu_updated', { reason: 'product_deleted', productId });

    if (existing) {
      await logStaffActivity(req.authClient, {
        action: 'menu_deleted',
        category: 'menu',
        description: `Menghapus menu "${existing.name}" (#${existing.id})`,
        entityType: 'product',
        entityId: String(existing.id),
        oldValues: {
          name: existing.name,
          category: existing.category,
          price: Number(existing.price || 0),
          stock: Number(existing.stock || 0),
        },
      });
    }

    res.json({ success: true });
  } catch (err) {
    console.error('DELETE /api/products/:id error:', err);
    res.status(500).json({ error: 'Gagal menghapus produk' });
  }
});

// =========================================================================
// Category Management API (Admin only — dynamic categories in Supabase)
// =========================================================================
app.get('/api/categories', requireAdmin, async (req, res) => {
  try {
    const [catRes, prodRes] = await Promise.all([
      req.db.from('categories').select('*').neq('id', 'all').order('sort_order', { ascending: true }).order('name', { ascending: true }),
      req.db.from('products').select('id, category'),
    ]);
    if (catRes.error) throw catRes.error;
    if (prodRes.error) throw prodRes.error;

    const countByCat = {};
    (prodRes.data || []).forEach((p) => {
      if (p.category) countByCat[p.category] = (countByCat[p.category] || 0) + 1;
    });

    res.json((catRes.data || []).map((c) => mapCategory(c, countByCat[c.id] || 0)));
  } catch (err) {
    console.error('GET /api/categories error:', err);
    res.status(500).json({ error: 'Gagal memuat daftar kategori' });
  }
});

app.post('/api/categories', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    const description = String(req.body?.description || '').trim();
    const icon = String(req.body?.icon || 'restaurant_menu').trim() || 'restaurant_menu';
    const image = String(req.body?.image || '').trim();
    const isActive = req.body?.isActive !== undefined ? Boolean(req.body.isActive) : true;

    if (!name) return res.status(400).json({ error: 'Nama kategori wajib diisi' });
    if (name.length > 60) return res.status(400).json({ error: 'Nama kategori maksimal 60 karakter' });

    const { data: allCats, error: fetchErr } = await req.db.from('categories').select('id, name, sort_order');
    if (fetchErr) throw fetchErr;

    const existingList = allCats || [];
    const isDuplicate = existingList.some((c) => String(c.name || '').trim().toLowerCase() === name.toLowerCase());
    if (isDuplicate) {
      return res.status(409).json({ error: `Kategori "${name}" sudah ada. Gunakan nama lain.` });
    }

    const existingIds = new Set(existingList.map((c) => c.id));
    let newId = slugifyCategoryId(name);
    if (newId === 'all' || existingIds.has(newId)) {
      let suffix = 2;
      while (existingIds.has(`${newId}-${suffix}`)) suffix += 1;
      newId = `${newId}-${suffix}`;
    }

    const maxSort = existingList.reduce((max, c) => Math.max(max, Number(c.sort_order || 0)), 0);

    const { data, error } = await req.db
      .from('categories')
      .insert({
        id: newId,
        name,
        description,
        icon,
        image,
        is_active: isActive,
        sort_order: maxSort + 1,
      })
      .select()
      .single();

    if (error) {
      if (error.code === '23505') {
        return res.status(409).json({ error: `Kategori "${name}" sudah digunakan.` });
      }
      throw error;
    }

    const mapped = mapCategory(data, 0);
    broadcastEvent('menu_updated', { reason: 'category_created', categoryId: mapped.id });

    await logStaffActivity(req.authClient, {
      action: 'category_created',
      category: 'category',
      description: `Menambahkan kategori baru "${mapped.name}"`,
      entityType: 'category',
      entityId: mapped.id,
      newValues: {
        name: mapped.name,
        description: mapped.description,
        icon: mapped.icon,
        is_active: mapped.isActive,
      },
    });

    res.status(201).json(mapped);
  } catch (err) {
    console.error('POST /api/categories error:', err);
    res.status(500).json({ error: 'Gagal menambahkan kategori' });
  }
});

app.put('/api/categories/:id', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const catId = String(req.params.id || '').trim();
    if (!catId || catId === 'all') {
      return res.status(400).json({ error: 'Kategori sistem tidak dapat diubah' });
    }

    const name = String(req.body?.name || '').trim();
    const description = String(req.body?.description || '').trim();
    const icon = String(req.body?.icon || 'restaurant_menu').trim() || 'restaurant_menu';
    const image = String(req.body?.image || '').trim();
    const isActive = req.body?.isActive !== undefined ? Boolean(req.body.isActive) : true;

    if (!name) return res.status(400).json({ error: 'Nama kategori wajib diisi' });
    if (name.length > 60) return res.status(400).json({ error: 'Nama kategori maksimal 60 karakter' });

    const { data: allCats, error: fetchErr } = await req.db.from('categories').select('*');
    if (fetchErr) throw fetchErr;

    const existingList = allCats || [];
    const prevCat = existingList.find((c) => c.id === catId);
    if (!prevCat) {
      return res.status(404).json({ error: 'Kategori tidak ditemukan' });
    }

    const isDuplicate = existingList.some(
      (c) => c.id !== catId && String(c.name || '').trim().toLowerCase() === name.toLowerCase()
    );
    if (isDuplicate) {
      return res.status(409).json({ error: `Nama kategori "${name}" sudah digunakan kategori lain.` });
    }

    const { data, error } = await req.db
      .from('categories')
      .update({
        name,
        description,
        icon,
        image,
        is_active: isActive,
      })
      .eq('id', catId)
      .select()
      .single();

    if (error) {
      if (error.code === '23505') {
        return res.status(409).json({ error: `Nama kategori "${name}" sudah digunakan.` });
      }
      throw error;
    }

    const { count } = await req.db
      .from('products')
      .select('id', { count: 'exact', head: true })
      .eq('category', catId);

    const mapped = mapCategory(data, count || 0);
    broadcastEvent('menu_updated', { reason: 'category_updated', categoryId: mapped.id });

    const oldValues = {};
    const newValues = {};
    const changed = [];
    for (const k of ['name', 'description', 'icon', 'image', 'is_active']) {
      if ((prevCat[k] ?? '') !== (data[k] ?? '')) {
        oldValues[k] = prevCat[k] ?? '';
        newValues[k] = data[k] ?? '';
        changed.push(k);
      }
    }
    if (changed.length > 0) {
      const onlyStatus = changed.length === 1 && changed[0] === 'is_active';
      await logStaffActivity(req.authClient, {
        action: onlyStatus ? 'category_status_changed' : 'category_updated',
        category: 'category',
        description: onlyStatus
          ? `${data.is_active ? 'Mengaktifkan' : 'Menonaktifkan'} kategori "${data.name}"`
          : `Mengedit kategori "${prevCat.name}"${prevCat.name !== data.name ? ` menjadi "${data.name}"` : ''}`,
        entityType: 'category',
        entityId: mapped.id,
        oldValues,
        newValues,
      });
    }

    res.json(mapped);
  } catch (err) {
    console.error('PUT /api/categories/:id error:', err);
    res.status(500).json({ error: 'Gagal memperbarui kategori' });
  }
});

app.patch('/api/categories/:id/status', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const catId = String(req.params.id || '').trim();
    if (!catId || catId === 'all') {
      return res.status(400).json({ error: 'Kategori sistem tidak dapat dinonaktifkan' });
    }
    if (req.body?.isActive === undefined) {
      return res.status(400).json({ error: 'Status isActive wajib diisi' });
    }

    const { data: prevCat, error: prevErr } = await req.db
      .from('categories')
      .select('id, name, is_active')
      .eq('id', catId)
      .maybeSingle();
    if (prevErr) throw prevErr;
    if (!prevCat) return res.status(404).json({ error: 'Kategori tidak ditemukan' });

    const { data, error } = await req.db
      .from('categories')
      .update({ is_active: Boolean(req.body.isActive) })
      .eq('id', catId)
      .select()
      .maybeSingle();

    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Kategori tidak ditemukan' });

    const { count } = await req.db
      .from('products')
      .select('id', { count: 'exact', head: true })
      .eq('category', catId);

    const mapped = mapCategory(data, count || 0);
    broadcastEvent('menu_updated', { reason: 'category_status_changed', categoryId: mapped.id, isActive: mapped.isActive });

    if (Boolean(prevCat.is_active !== false) !== Boolean(data.is_active !== false)) {
      await logStaffActivity(req.authClient, {
        action: 'category_status_changed',
        category: 'category',
        description: `${data.is_active ? 'Mengaktifkan' : 'Menonaktifkan'} kategori "${data.name}"`,
        entityType: 'category',
        entityId: mapped.id,
        oldValues: { category_name: prevCat.name, is_active: prevCat.is_active !== false },
        newValues: { category_name: data.name, is_active: data.is_active !== false },
      });
    }

    res.json(mapped);
  } catch (err) {
    console.error('PATCH /api/categories/:id/status error:', err);
    res.status(500).json({ error: 'Gagal mengubah status kategori' });
  }
});

app.delete('/api/categories/:id', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const catId = String(req.params.id || '').trim();
    if (!catId || catId === 'all') {
      return res.status(400).json({ error: 'Kategori sistem tidak dapat dihapus' });
    }

    const { data: existing, error: fetchErr } = await req.db
      .from('categories')
      .select('id, name')
      .eq('id', catId)
      .maybeSingle();
    if (fetchErr) throw fetchErr;
    if (!existing) return res.status(404).json({ error: 'Kategori tidak ditemukan' });

    // Validasi aman: cegah hapus jika masih ada produk yang menggunakan kategori ini
    const { count, error: countErr } = await req.db
      .from('products')
      .select('id', { count: 'exact', head: true })
      .eq('category', catId);
    if (countErr) throw countErr;

    const productCount = Number(count || 0);
    if (productCount > 0) {
      return res.status(409).json({
        error: `Kategori "${existing.name}" masih digunakan oleh ${productCount} produk. Pindahkan produk tersebut ke kategori lain terlebih dahulu sebelum menghapus.`,
        productCount,
      });
    }

    const { error: delErr } = await req.db
      .from('categories')
      .delete()
      .eq('id', catId);
    if (delErr) throw delErr;

    broadcastEvent('menu_updated', { reason: 'category_deleted', categoryId: catId });

    await logStaffActivity(req.authClient, {
      action: 'category_deleted',
      category: 'category',
      description: `Menghapus kategori "${existing.name}"`,
      entityType: 'category',
      entityId: catId,
      oldValues: { id: existing.id, name: existing.name },
    });

    res.json({ success: true, id: catId, name: existing.name });
  } catch (err) {
    console.error('DELETE /api/categories/:id error:', err);
    res.status(500).json({ error: 'Gagal menghapus kategori' });
  }
});

// Reports API (Owner & Admin only — blocked for Kasir)
app.get('/api/reports/daily', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const { data: orders, error } = await req.db.from('orders').select('*');
    if (error) throw error;

    const list = orders || [];
    const totalOrders = list.length;
    const paidOrders = list.filter((o) => o.payment_status === 'paid');
    const totalRevenue = paidOrders.reduce((sum, o) => sum + (o.total || 0), 0);
    const pendingCount = list.filter((o) => o.status === 'pending').length;
    const processingCount = list.filter((o) => o.status === 'processing').length;

    const itemMap = {};
    list.forEach((o) => {
      (o.items || []).forEach((item) => {
        itemMap[item.name] = (itemMap[item.name] || 0) + (item.quantity || 1);
      });
    });

    const popularItems = Object.entries(itemMap)
      .map(([name, qty]) => ({ name, qty }))
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 5);

    res.json({
      totalOrders,
      paidCount: paidOrders.length,
      totalRevenue,
      pendingCount,
      processingCount,
      popularItems,
    });
  } catch (err) {
    console.error('GET /api/reports/daily error:', err);
    res.status(500).json({ error: 'Gagal memuat laporan' });
  }
});

// Helper tanggal & jam WIB (UTC+7) untuk analitik laporan penjualan
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const ID_MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const ID_DAYS_SHORT = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

function toWibDateKey(dateInput) {
  const dt = new Date(dateInput);
  if (Number.isNaN(dt.getTime())) return null;
  const wib = new Date(dt.getTime() + WIB_OFFSET_MS);
  const y = wib.getUTCFullYear();
  const m = String(wib.getUTCMonth() + 1).padStart(2, '0');
  const d = String(wib.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function toWibHour(dateInput) {
  const dt = new Date(dateInput);
  if (Number.isNaN(dt.getTime())) return null;
  const wib = new Date(dt.getTime() + WIB_OFFSET_MS);
  return wib.getUTCHours();
}

function parseDateKeySafe(key) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(key || ''))) return null;
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return key;
}

function shiftDateKey(dateKey, deltaDays) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const ny = dt.getUTCFullYear();
  const nm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const nd = String(dt.getUTCDate()).padStart(2, '0');
  return `${ny}-${nm}-${nd}`;
}

function formatDateKeyLabel(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return {
    shortLabel: `${d} ${ID_MONTHS_SHORT[m - 1]}`,
    fullLabel: `${ID_DAYS_SHORT[dt.getUTCDay()]}, ${d} ${ID_MONTHS_SHORT[m - 1]} ${y}`,
  };
}

// Sales Analytics API (Owner & Admin only — blocked for Kasir, real database data filtered by WIB period)
app.get('/api/reports/analytics', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const todayKey = toWibDateKey(new Date());
    const rawPeriod = String(req.query.period || '7d').toLowerCase();
    let periodType = ['today', '7d', '30d', 'custom'].includes(rawPeriod) ? rawPeriod : '7d';

    let startKey = todayKey;
    let endKey = todayKey;

    if (periodType === 'today') {
      startKey = todayKey;
      endKey = todayKey;
    } else if (periodType === '7d') {
      startKey = shiftDateKey(todayKey, -6);
      endKey = todayKey;
    } else if (periodType === '30d') {
      startKey = shiftDateKey(todayKey, -29);
      endKey = todayKey;
    } else if (periodType === 'custom') {
      const parsedStart = parseDateKeySafe(req.query.startDate);
      const parsedEnd = parseDateKeySafe(req.query.endDate);
      if (!parsedStart || !parsedEnd) {
        return res.status(400).json({ error: 'Format tanggal custom tidak valid (YYYY-MM-DD)' });
      }
      startKey = parsedStart <= parsedEnd ? parsedStart : parsedEnd;
      endKey = parsedStart <= parsedEnd ? parsedEnd : parsedStart;
    }

    // Build continuous date keys list (cap max 366 days for safety)
    const dateKeys = [];
    let cursor = startKey;
    while (cursor <= endKey && dateKeys.length < 366) {
      dateKeys.push(cursor);
      cursor = shiftDateKey(cursor, 1);
    }
    if (dateKeys.length > 0) {
      endKey = dateKeys[dateKeys.length - 1];
    }

    const startUtcIso = new Date(`${startKey}T00:00:00.000+07:00`).toISOString();
    const endUtcIso = new Date(`${endKey}T23:59:59.999+07:00`).toISOString();

    const [ordersRes, productsRes, categoriesRes] = await Promise.all([
      req.db
        .from('orders')
        .select('*')
        .gte('created_at', startUtcIso)
        .lte('created_at', endUtcIso)
        .order('created_at', { ascending: true }),
      req.db.from('products').select('id, name, category, cost_price'),
      req.db.from('categories').select('id, name, sort_order').order('sort_order', { ascending: true }),
    ]);

    if (ordersRes.error) throw ordersRes.error;
    if (productsRes.error) throw productsRes.error;
    if (categoriesRes.error) throw categoriesRes.error;

    const ordersList = ordersRes.data || [];
    const productsList = productsRes.data || [];
    const categoriesList = categoriesRes.data || [];

    // Map kategori & produk dari database
    const categoryNameById = {};
    categoriesList.forEach((c) => {
      if (c.id && c.id !== 'all') {
        categoryNameById[c.id] = c.name || c.id;
      }
    });

    const productCatById = {};
    const productCatByName = {};
    const productCostById = {};
    const productCostByName = {};
    let productsWithHpp = 0;
    productsList.forEach((p) => {
      const costVal = Number(p.cost_price || 0);
      if (costVal > 0) productsWithHpp += 1;
      if (p.id != null) {
        productCatById[String(p.id)] = p.category || 'lainnya';
        productCostById[String(p.id)] = costVal;
      }
      if (p.name) {
        const lower = String(p.name).trim().toLowerCase();
        productCatByName[lower] = p.category || 'lainnya';
        productCostByName[lower] = costVal;
      }
    });

    // Summary stats (pendapatan hanya dari transaksi yang sudah dibayar)
    const totalOrders = ordersList.length;
    const paidOrders = ordersList.filter((o) => o.payment_status === 'paid');
    const paidCount = paidOrders.length;
    const unpaidCount = totalOrders - paidCount;
    const totalRevenue = paidOrders.reduce((sum, o) => sum + Number(o.total || 0), 0);
    const netSalesSubtotal = paidOrders.reduce((sum, o) => {
      if (o.subtotal !== undefined && o.subtotal !== null) return sum + Number(o.subtotal);
      return sum + Math.round(Number(o.total || 0) / 1.1);
    }, 0);
    const totalTax = paidOrders.reduce((sum, o) => {
      if (o.tax !== undefined && o.tax !== null) return sum + Number(o.tax);
      const sub = o.subtotal !== undefined && o.subtotal !== null
        ? Number(o.subtotal)
        : Math.round(Number(o.total || 0) / 1.1);
      return sum + Math.max(0, Number(o.total || 0) - sub);
    }, 0);
    const totalServiceFee = paidOrders.reduce((sum, o) => sum + Number(o.service_fee || 0), 0);
    const qrisOrders = paidOrders.filter((o) => String(o.payment_method || '').toLowerCase().includes('qris'));
    const cashOrders = paidOrders.filter((o) => !String(o.payment_method || '').toLowerCase().includes('qris'));
    const qrisCount = qrisOrders.length;
    const qrisRevenue = qrisOrders.reduce((sum, o) => sum + Number(o.total || 0), 0);
    const cashCount = cashOrders.length;
    const cashRevenue = cashOrders.reduce((sum, o) => sum + Number(o.total || 0), 0);
    const pendingCount = ordersList.filter((o) => o.status === 'pending').length;
    const processingCount = ordersList.filter((o) => o.status === 'processing').length;
    const avgOrderValue = paidCount > 0 ? Math.round(totalRevenue / paidCount) : 0;

    // Daily trend buckets (continuous calendar range)
    const dailyMap = {};
    dateKeys.forEach((key) => {
      const labels = formatDateKeyLabel(key);
      dailyMap[key] = {
        date: key,
        label: labels.shortLabel,
        fullDate: labels.fullLabel,
        revenue: 0,
        netSales: 0,
        tax: 0,
        cogs: 0,
        grossProfit: 0,
        transactions: 0,
        paidTransactions: 0,
      };
    });

    // Hourly trend buckets (00..23 WIB)
    const hourlyTrend = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      label: `${String(hour).padStart(2, '0')}:00`,
      transactions: 0,
      paidTransactions: 0,
      revenue: 0,
      netSales: 0,
      tax: 0,
      cogs: 0,
      grossProfit: 0,
    }));

    ordersList.forEach((o) => {
      const isPaid = o.payment_status === 'paid';
      const orderTotal = Number(o.total || 0);
      const orderNetSales = o.subtotal !== undefined && o.subtotal !== null
        ? Number(o.subtotal)
        : Math.round(orderTotal / 1.1);
      const orderTax = o.tax !== undefined && o.tax !== null
        ? Number(o.tax)
        : Math.max(0, orderTotal - orderNetSales);
      let orderCogs = 0;
      if (isPaid && Array.isArray(o.items)) {
        o.items.forEach((item) => {
          const qty = Number(item.quantity || 1);
          const snapCost = item.costPrice !== undefined && item.costPrice !== null ? Number(item.costPrice) : 0;
          const itemNameLower = String(item.name || '').trim().toLowerCase();
          const prodCost =
            (item.productId != null && productCostById[String(item.productId)]) ||
            productCostByName[itemNameLower] ||
            0;
          const unitCost = snapCost > 0 ? snapCost : prodCost;
          if (unitCost > 0) orderCogs += unitCost * qty;
        });
      }
      const orderGrossProfit = orderNetSales - orderCogs;
      const dKey = toWibDateKey(o.created_at);
      const hr = toWibHour(o.created_at);

      if (dKey && dailyMap[dKey]) {
        dailyMap[dKey].transactions += 1;
        if (isPaid) {
          dailyMap[dKey].paidTransactions += 1;
          dailyMap[dKey].revenue += orderTotal;
          dailyMap[dKey].netSales += orderNetSales;
          dailyMap[dKey].tax += orderTax;
          dailyMap[dKey].cogs += orderCogs;
          dailyMap[dKey].grossProfit += orderGrossProfit;
        }
      }

      if (hr !== null && hourlyTrend[hr]) {
        hourlyTrend[hr].transactions += 1;
        if (isPaid) {
          hourlyTrend[hr].paidTransactions += 1;
          hourlyTrend[hr].revenue += orderTotal;
          hourlyTrend[hr].netSales += orderNetSales;
          hourlyTrend[hr].tax += orderTax;
          hourlyTrend[hr].cogs += orderCogs;
          hourlyTrend[hr].grossProfit += orderGrossProfit;
        }
      }
    });

    const dailyTrend = dateKeys.map((k) => dailyMap[k]);

    // Peak hour analysis (berdasarkan jumlah transaksi terbanyak, tie-break pendapatan)
    let peakHour = null;
    hourlyTrend.forEach((h) => {
      if (h.transactions <= 0) return;
      if (
        !peakHour ||
        h.transactions > peakHour.transactions ||
        (h.transactions === peakHour.transactions && h.revenue > peakHour.revenue)
      ) {
        peakHour = {
          hour: h.hour,
          label: `${String(h.hour).padStart(2, '0')}:00 - ${String((h.hour + 1) % 24).padStart(2, '0')}:00 WIB`,
          shortLabel: h.label,
          transactions: h.transactions,
          revenue: h.revenue,
        };
      }
    });

    // Category breakdown, Top Menus & HPP / Gross Profit (hanya dari transaksi yang sudah dibayar)
    const catMap = {};
    const menuMap = {};
    let totalItemRevenue = 0;
    let totalCogs = 0;
    let totalItemsSold = 0;
    let itemsWithHpp = 0;

    paidOrders.forEach((o) => {
      (o.items || []).forEach((item) => {
        const qty = Number(item.quantity || 1);
        const itemRevenue =
          item.subtotal !== undefined && item.subtotal !== null
            ? Number(item.subtotal)
            : Number(item.price || 0) * qty;
        const itemName = String(item.name || 'Menu Lainnya').trim();
        const itemNameLower = itemName.toLowerCase();

        // Hitung HPP: gunakan snapshot costPrice pada item transaksi (jika > 0), fallback ke cost_price produk saat ini
        const snapCost = item.costPrice !== undefined && item.costPrice !== null ? Number(item.costPrice) : 0;
        const prodCost =
          (item.productId != null && productCostById[String(item.productId)]) ||
          productCostByName[itemNameLower] ||
          0;
        const unitCost = snapCost > 0 ? snapCost : prodCost;
        totalItemsSold += qty;
        if (unitCost > 0) {
          totalCogs += unitCost * qty;
          itemsWithHpp += qty;
        }

        const catId =
          (item.productId != null && productCatById[String(item.productId)]) ||
          productCatByName[itemNameLower] ||
          'lainnya';
        const catName =
          categoryNameById[catId] ||
          (catId === 'lainnya' ? 'Lainnya' : catId.charAt(0).toUpperCase() + catId.slice(1));

        if (!catMap[catId]) {
          catMap[catId] = { categoryId: catId, categoryName: catName, qty: 0, revenue: 0 };
        }
        catMap[catId].qty += qty;
        catMap[catId].revenue += itemRevenue;
        totalItemRevenue += itemRevenue;

        if (!menuMap[itemName]) {
          menuMap[itemName] = { name: itemName, categoryName: catName, qty: 0, revenue: 0 };
        }
        menuMap[itemName].qty += qty;
        menuMap[itemName].revenue += itemRevenue;
      });
    });

    const categoryBreakdown = Object.values(catMap)
      .sort((a, b) => b.revenue - a.revenue)
      .map((c) => ({
        ...c,
        percentage:
          totalItemRevenue > 0
            ? Number(((c.revenue / totalItemRevenue) * 100).toFixed(1))
            : 0,
      }));

    const menuEntries = Object.values(menuMap);
    const topMenusByQty = [...menuEntries]
      .sort((a, b) => b.qty - a.qty || b.revenue - a.revenue);
    const topMenusByRevenue = [...menuEntries]
      .sort((a, b) => b.revenue - a.revenue || b.qty - a.qty);

    const periodLabels = {
      today: `Hari Ini (${formatDateKeyLabel(todayKey).fullLabel})`,
      '7d': `7 Hari Terakhir (${formatDateKeyLabel(startKey).shortLabel} – ${formatDateKeyLabel(endKey).shortLabel})`,
      '30d': `30 Hari Terakhir (${formatDateKeyLabel(startKey).shortLabel} – ${formatDateKeyLabel(endKey).shortLabel})`,
      custom:
        startKey === endKey
          ? formatDateKeyLabel(startKey).fullLabel
          : `${formatDateKeyLabel(startKey).shortLabel} – ${formatDateKeyLabel(endKey).shortLabel}`,
    };

    const grossProfit = netSalesSubtotal - totalCogs;
    const grossMarginPct =
      netSalesSubtotal > 0 ? Number(((grossProfit / netSalesSubtotal) * 100).toFixed(1)) : 0;

    res.json({
      period: {
        type: periodType,
        startDate: startKey,
        endDate: endKey,
        label: periodLabels[periodType],
        totalDays: dateKeys.length,
      },
      summary: {
        totalRevenue,
        netSalesSubtotal,
        totalTax,
        totalServiceFee,
        totalCogs,
        grossProfit,
        grossMarginPct,
        hppCoverage: {
          itemsWithHpp,
          totalItemsSold,
          productsWithHpp,
          totalProducts: productsList.length,
        },
        totalOrders,
        paidCount,
        unpaidCount,
        qrisCount,
        qrisRevenue,
        cashCount,
        cashRevenue,
        pendingCount,
        processingCount,
        avgOrderValue,
      },
      dailyTrend,
      hourlyTrend,
      peakHour,
      categoryBreakdown,
      topMenusByQty,
      topMenusByRevenue,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error('GET /api/reports/analytics error:', err);
    res.status(500).json({ error: 'Gagal memuat analitik laporan penjualan' });
  }
});

// Waiter Call API
app.post('/api/call-waiter', async (req, res) => {
  try {
    const { table, serviceType } = req.body;
    const tableNumber = table ? String(table).padStart(2, '0') : '00';
    if (tableNumber !== '00') {
      const { data: tableInfo, error: tableErr } = await supabase
        .from('cafe_tables')
        .select('number')
        .eq('number', tableNumber)
        .maybeSingle();
      if (tableErr) throw tableErr;
      if (!tableInfo) {
        return res.status(400).json({ error: `Meja ${tableNumber} tidak terdaftar.` });
      }
    }
    const timeString =
      new Date().toLocaleTimeString('id-ID', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Asia/Jakarta',
      }) + ' WIB';

    const callRow = {
      table_number: tableNumber,
      service_type: serviceType || 'Panggil Pelayan',
      time_string: timeString,
    };

    const { error } = await supabase
      .from('waiter_calls')
      .insert(callRow);

    if (error) throw error;

    const alertData = {
      id: Date.now(),
      table: callRow.table_number,
      serviceType: callRow.service_type,
      timeString: callRow.time_string,
    };
    broadcastEvent('waiter_called', alertData);
    res.json({ success: true, alertData });
  } catch (err) {
    console.error('POST /api/call-waiter error:', err);
    res.status(500).json({ error: 'Gagal memanggil pelayan' });
  }
});

app.get('/api/waiter-calls', requireAdmin, async (req, res) => {
  try {
    const { data, error } = await req.db
      .from('waiter_calls')
      .select('*')
      .eq('is_resolved', false)
      .order('created_at', { ascending: false })
      .limit(20);
    if (error) throw error;
    res.json(data || []);
  } catch (err) {
    res.status(500).json({ error: 'Gagal memuat panggilan pelayan' });
  }
});

// Feedback API
app.post('/api/feedback', async (req, res) => {
  try {
    const { table, customerName, rating, message } = req.body;
    const feedbackRow = {
      table_number: table ? String(table).padStart(2, '0') : '00',
      customer_name: customerName || 'Pelanggan',
      rating: Number(rating) || 5,
      message: message || '',
      created_at: new Date().toISOString(),
    };

    const { error } = await supabase
      .from('feedback')
      .insert(feedbackRow);

    if (error) throw error;

    const mapped = {
      id: Date.now(),
      table: feedbackRow.table_number,
      customerName: feedbackRow.customer_name,
      rating: feedbackRow.rating,
      message: feedbackRow.message,
      createdAt: feedbackRow.created_at,
    };
    broadcastEvent('new_feedback', mapped);
    res.status(201).json(mapped);
  } catch (err) {
    console.error('POST /api/feedback error:', err);
    res.status(500).json({ error: 'Gagal mengirim ulasan' });
  }
});

app.get('/api/feedback', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const { data, error } = await req.db
      .from('feedback')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) throw error;
    res.json(
      (data || []).map((f) => ({
        id: f.id,
        table: f.table_number,
        customerName: f.customer_name,
        rating: f.rating,
        message: f.message,
        createdAt: f.created_at,
        timeWib: formatWibDateTime(f.created_at),
      }))
    );
  } catch (err) {
    res.status(500).json({ error: 'Gagal memuat ulasan' });
  }
});

app.get('/api/feedback/:id', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const feedbackId = Number(req.params.id);
    if (!Number.isInteger(feedbackId) || feedbackId <= 0) {
      return res.status(400).json({ error: 'ID ulasan tidak valid' });
    }
    const { data, error } = await req.db
      .from('feedback')
      .select('*')
      .eq('id', feedbackId)
      .maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Ulasan tidak ditemukan' });
    res.json({
      id: data.id,
      table: data.table_number,
      customerName: data.customer_name,
      rating: data.rating,
      message: data.message,
      createdAt: data.created_at,
      timeWib: formatWibDateTime(data.created_at),
    });
  } catch (err) {
    console.error('GET /api/feedback/:id error:', err);
    res.status(500).json({ error: 'Gagal memuat detail ulasan' });
  }
});

// Auth API (Supabase Auth — strictly requires app_metadata.role IN ('owner', 'admin', 'kasir'))
app.post('/api/auth/login', async (req, res) => {
  const email = (req.body.email || req.body.username || '').trim();
  const password = (req.body.password || '').trim();

  if (!email || !password) {
    return res.status(400).json({ success: false, error: 'Email dan password wajib diisi' });
  }

  try {
    const loginClient = createClient(SUPABASE_URL, SUPABASE_PUBLIC_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
      realtime: { transport: ws },
    });
    const { data, error } = await loginClient.auth.signInWithPassword({
      email,
      password,
    });

    if (error || !data?.session || !data?.user) {
      const errMsg = String(error?.message || '').toLowerCase();
      const reason = errMsg.includes('banned')
        ? 'Akun dinonaktifkan'
        : 'Email atau password salah';
      await logLoginFailure(email, reason);
      return res.status(401).json({
        success: false,
        error: reason === 'Akun dinonaktifkan'
          ? 'Akun ini telah dinonaktifkan. Hubungi Owner atau Admin.'
          : 'Email atau password salah',
      });
    }

    const trustedRole = getTrustedStaffRole(data.user);
    if (!trustedRole) {
      await logLoginFailure(email, 'Akun tidak memiliki role staff (owner/admin/kasir)');
      return res.status(403).json({
        success: false,
        error: 'Akses ditolak: akun ini tidak memiliki role owner, admin, atau kasir.',
      });
    }

    if (!isStaffAccountActive(data.user)) {
      await logLoginFailure(email, 'Akun dinonaktifkan');
      return res.status(403).json({
        success: false,
        error: 'Akun ini telah dinonaktifkan. Hubungi Owner atau Admin.',
      });
    }

    const sessionClient = createClient(SUPABASE_URL, SUPABASE_PUBLIC_KEY, {
      global: { headers: { Authorization: `Bearer ${data.session.access_token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
      realtime: { transport: ws },
    });
    await logStaffActivity(sessionClient, {
      action: 'login_success',
      category: 'auth',
      description: `Login berhasil ke dashboard DORE POS (${formatRoleLabel(trustedRole)})`,
      entityType: 'auth',
      entityId: data.user.id,
      newValues: { email: data.user.email, role: trustedRole },
    });

    res.json({
      success: true,
      token: data.session.access_token,
      user: formatStaffUser(data.user),
    });
  } catch (err) {
    console.error('POST /api/auth/login error:', err);
    res.status(500).json({ success: false, error: 'Gagal menghubungi server autentikasi' });
  }
});

app.post('/api/auth/logout', requireAdmin, async (req, res) => {
  try {
    await logStaffActivity(req.authClient, {
      action: 'logout',
      category: 'auth',
      description: 'Logout dari dashboard DORE POS',
      entityType: 'auth',
      entityId: req.adminUser.id,
    });
    res.json({ success: true });
  } catch (err) {
    res.json({ success: true });
  }
});

app.get('/api/auth/me', requireAdmin, (req, res) => {
  res.json({
    authenticated: true,
    user: formatStaffUser(req.adminUser),
  });
});

// Upload Admin/Staff Avatar to Supabase Storage 'avatars/<user_id>/' (owner-only RLS)
app.post('/api/auth/avatar', requireAdmin, async (req, res) => {
  try {
    const { dataUrl, fileName } = req.body || {};
    if (!dataUrl || typeof dataUrl !== 'string') {
      return res.status(400).json({ error: 'File foto profil tidak ditemukan' });
    }

    const match = dataUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,(.+)$/i);
    if (!match) {
      return res.status(400).json({ error: 'Format foto profil harus JPG, PNG, atau WEBP' });
    }

    const mimeType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length > 3 * 1024 * 1024) {
      return res.status(400).json({ error: 'Ukuran foto profil maksimal 3 MB' });
    }

    const extMap = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
    const ext = extMap[mimeType] || 'jpg';
    const userId = req.adminUser.id;
    const storagePath = `${userId}/avatar-${Date.now()}.${ext}`;

    const { error: uploadErr } = await req.db.storage
      .from('avatars')
      .upload(storagePath, buffer, {
        contentType: mimeType,
        upsert: true,
      });

    if (uploadErr) throw uploadErr;

    const { data: pubData } = req.db.storage.from('avatars').getPublicUrl(storagePath);
    const publicUrl = pubData.publicUrl;

    // Bersihkan avatar lama milik user sendiri (best-effort)
    const oldPath = String(req.adminUser.user_metadata?.avatar_path || '').trim();
    if (oldPath && oldPath.startsWith(`${userId}/`) && oldPath !== storagePath) {
      await req.db.storage.from('avatars').remove([oldPath]).catch(() => {});
    }

    // Simpan avatar_url & avatar_path ke Supabase Auth user_metadata (role di app_metadata tidak tersentuh)
    const updatedUser = await updateSupabaseAuthUser(req.adminToken, {
      data: {
        avatar_url: publicUrl,
        avatar_path: storagePath,
      },
    });

    res.json({
      success: true,
      url: publicUrl,
      path: storagePath,
      user: formatStaffUser(updatedUser),
    });
  } catch (err) {
    console.error('POST /api/auth/avatar error:', err);
    res.status(500).json({ error: 'Gagal mengunggah foto profil: ' + (err.message || 'error') });
  }
});

// Update Admin/Staff Profile (display name & optional avatar removal — role is NEVER editable here)
app.put('/api/auth/profile', requireAdmin, async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    const removeAvatar = Boolean(req.body?.removeAvatar);
    const prevName = formatStaffUser(req.adminUser).name;
    const hadAvatar = Boolean(req.adminUser.user_metadata?.avatar_url);

    if (!name || name.length < 2) {
      return res.status(400).json({ error: 'Nama tampilan minimal 2 karakter' });
    }
    if (name.length > 60) {
      return res.status(400).json({ error: 'Nama tampilan maksimal 60 karakter' });
    }

    // Explicitly whitelist ONLY safe display fields (ignore any role/app_metadata attempts)
    const safeMetadata = { name };

    if (removeAvatar) {
      const userId = req.adminUser.id;
      const oldPath = String(req.adminUser.user_metadata?.avatar_path || '').trim();
      if (oldPath && oldPath.startsWith(`${userId}/`)) {
        await req.db.storage.from('avatars').remove([oldPath]).catch(() => {});
      }
      safeMetadata.avatar_url = '';
      safeMetadata.avatar_path = '';
    }

    const updatedUser = await updateSupabaseAuthUser(req.adminToken, {
      data: safeMetadata,
    });

    const formatted = formatStaffUser(updatedUser);
    await logStaffActivity(req.authClient, {
      action: 'profile_updated',
      category: 'auth',
      description: `Memperbarui profil akun (${formatted.name})`,
      entityType: 'account',
      entityId: req.adminUser.id,
      oldValues: { name: prevName, has_avatar: hadAvatar },
      newValues: { name: formatted.name, has_avatar: Boolean(formatted.avatarUrl) },
    });

    res.json({
      success: true,
      user: formatted,
    });
  } catch (err) {
    console.error('PUT /api/auth/profile error:', err);
    res.status(err.status || 500).json({ error: err.message || 'Gagal memperbarui profil' });
  }
});

// Change Admin/Staff Password via Supabase Auth (verifies old password first, never stores plaintext)
app.post('/api/auth/change-password', requireAdmin, async (req, res) => {
  try {
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    const confirmPassword = String(req.body?.confirmPassword || '');

    if (!currentPassword || !newPassword || !confirmPassword) {
      return res.status(400).json({ error: 'Password lama, password baru, dan konfirmasi wajib diisi' });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ error: 'Password baru minimal 6 karakter' });
    }
    if (newPassword !== confirmPassword) {
      return res.status(400).json({ error: 'Konfirmasi password baru tidak cocok' });
    }
    if (newPassword === currentPassword) {
      return res.status(400).json({ error: 'Password baru tidak boleh sama dengan password lama' });
    }

    // 1. Verifikasi password lama menggunakan Supabase Auth
    const verifyClient = createClient(SUPABASE_URL, SUPABASE_PUBLIC_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
      realtime: { transport: ws },
    });
    const { data: signInData, error: signInErr } = await verifyClient.auth.signInWithPassword({
      email: req.adminUser.email,
      password: currentPassword,
    });

    if (signInErr || !signInData?.session?.access_token) {
      return res.status(401).json({ error: 'Password lama salah. Silakan coba lagi.' });
    }

    // 2. Perbarui password menggunakan Supabase Auth (GoTrue REST API)
    await updateSupabaseAuthUser(signInData.session.access_token, {
      password: newPassword,
    });

    // 3. Terbitkan sesi token baru dengan password baru agar admin tidak ter-logout mendadak
    const { data: newSessionData } = await verifyClient.auth.signInWithPassword({
      email: req.adminUser.email,
      password: newPassword,
    });

    const nextToken = newSessionData?.session?.access_token || req.adminToken;
    const logClient = createClient(SUPABASE_URL, SUPABASE_PUBLIC_KEY, {
      global: { headers: { Authorization: `Bearer ${nextToken}` } },
      auth: { persistSession: false, autoRefreshToken: false },
      realtime: { transport: ws },
    });

    await logStaffActivity(logClient, {
      action: 'password_changed',
      category: 'auth',
      description: 'Mengubah password akun sendiri melalui Pengaturan Profil',
      entityType: 'account',
      entityId: req.adminUser.id,
    });

    res.json({
      success: true,
      message: 'Password berhasil diubah.',
      token: nextToken,
    });
  } catch (err) {
    console.error('POST /api/auth/change-password error:', err);
    res.status(err.status || 500).json({ error: err.message || 'Gagal mengubah password' });
  }
});

// =========================================================================
// Store Settings API (System Configuration — Owner & Admin write)
// =========================================================================
app.get('/api/settings', requireAdmin, async (req, res) => {
  try {
    const { data, error } = await req.db
      .from('store_settings')
      .select('*')
      .eq('id', 'default')
      .maybeSingle();
    if (error) throw error;
    const s = data || {};
    res.json(mapStoreSettings(s));
  } catch (err) {
    console.error('GET /api/settings error:', err);
    res.status(500).json({ error: 'Gagal memuat pengaturan toko' });
  }
});

app.put('/api/settings', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const { data: prev } = await req.db
      .from('store_settings')
      .select('*')
      .eq('id', 'default')
      .maybeSingle();

    const storeName = String(req.body?.storeName || '').trim();
    if (!storeName) return res.status(400).json({ error: 'Nama toko wajib diisi' });

    const rawTax = req.body?.taxPercent ?? prev?.tax_percent ?? 10;
    const rawService = req.body?.servicePercent ?? prev?.service_percent ?? 0;
    const taxPercent = Number(rawTax);
    const servicePercent = Number(rawService);
    if (!Number.isFinite(taxPercent) || taxPercent < 0 || taxPercent > 100) {
      return res.status(400).json({ error: 'Pajak (%) harus berupa angka antara 0 sampai 100' });
    }
    if (!Number.isFinite(servicePercent) || servicePercent < 0 || servicePercent > 100) {
      return res.status(400).json({ error: 'Tarif layanan (%) harus berupa angka antara 0 sampai 100' });
    }

    const updateObj = {
      store_name: storeName,
      tagline: String(req.body?.tagline ?? prev?.tagline ?? '').trim(),
      address: String(req.body?.address ?? prev?.address ?? '').trim(),
      phone: String(req.body?.phone ?? prev?.phone ?? '').trim(),
      tax_percent: Math.round(taxPercent * 100) / 100,
      service_percent: Math.round(servicePercent * 100) / 100,
      wifi_ssid: String(req.body?.wifiSsid ?? prev?.wifi_ssid ?? 'DORE_Guest').trim(),
      wifi_password: String(req.body?.wifiPassword ?? prev?.wifi_password ?? 'dorecoffee2026').trim(),
      about_title: String(req.body?.aboutTitle ?? prev?.about_title ?? 'Tentang DORE Coffee & Pastry').trim(),
      about_badge: String(req.body?.aboutBadge ?? prev?.about_badge ?? '100% Halal').trim(),
      about_description: String(req.body?.aboutDescription ?? prev?.about_description ?? '').trim(),
      hours_weekday: String(req.body?.hoursWeekday ?? prev?.hours_weekday ?? '06:30 – 22:00').trim(),
      hours_weekend: String(req.body?.hoursWeekend ?? prev?.hours_weekend ?? '06:30 – 03:00').trim(),
      updated_at: new Date().toISOString(),
    };

    const { data, error } = await req.db
      .from('store_settings')
      .update(updateObj)
      .eq('id', 'default')
      .select()
      .single();
    if (error) throw error;

    const oldValues = {};
    const newValues = {};
    for (const k of [
      'store_name',
      'tagline',
      'address',
      'phone',
      'tax_percent',
      'service_percent',
      'wifi_ssid',
      'wifi_password',
      'about_title',
      'about_badge',
      'about_description',
      'hours_weekday',
      'hours_weekend',
    ]) {
      if ((prev?.[k] ?? null) !== (data?.[k] ?? null)) {
        oldValues[k] = prev?.[k] ?? null;
        newValues[k] = data?.[k] ?? null;
      }
    }

    if (Object.keys(newValues).length > 0) {
      await logStaffActivity(req.authClient, {
        action: 'store_settings_updated',
        category: 'system',
        description: `Memperbarui pengaturan toko (${Object.keys(newValues).join(', ')})`,
        entityType: 'system',
        entityId: 'default',
        oldValues,
        newValues,
      });
    }

    const payload = mapStoreSettings(data);

    broadcastEvent('settings_updated', payload);
    broadcastEvent('menu_updated', { reason: 'settings_updated' });

    res.json(payload);
  } catch (err) {
    console.error('PUT /api/settings error:', err);
    res.status(500).json({ error: 'Gagal memperbarui pengaturan toko' });
  }
});

// =========================================================================
// Employee Account Management API (Kelola Akun — Owner & Admin only)
// =========================================================================
function isTestingAccountEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  return /^test-[a-z0-9-]+-e2e@/i.test(e) || e === 'test-owner-e2e@dorecoffee.com' || e === 'test-kasir-e2e@dorecoffee.com';
}

function isTestingActivityRow(row) {
  const name = String(row?.actor_name_snapshot || '');
  const desc = String(row?.description || '');
  return /\bE2E\b/i.test(name) || /test-[a-z0-9-]+-e2e@/i.test(desc) || /\bE2E\b/i.test(desc);
}

function mapAccountRpcError(err) {
  const msg = String(err?.message || 'Operasi akun gagal');
  const lower = msg.toLowerCase();
  if (
    lower.includes('forbidden') ||
    lower.includes('hanya owner') ||
    lower.includes('admin hanya dapat') ||
    lower.includes('satu-satunya akun owner')
  ) {
    return { status: 403, error: msg };
  }
  if (lower.includes('tidak ditemukan')) {
    return { status: 404, error: msg };
  }
  if (lower.includes('sudah terdaftar')) {
    return { status: 409, error: msg };
  }
  return { status: 400, error: msg };
}

// Defense-in-depth backend guard (mirrors Postgres RPC rules + protects DELETE & last active Owner)
async function assertCanManageTargetAccount(req, targetUserId, { operation, nextRole = null, nextActive = null }) {
  const { data: allAccounts, error } = await req.authClient.rpc('list_staff_accounts');
  if (error) throw error;
  const accounts = allAccounts || [];
  const target = accounts.find((a) => String(a.id) === String(targetUserId));
  if (!target) {
    const err = new Error('Akun karyawan tidak ditemukan');
    err.httpStatus = 404;
    throw err;
  }

  const targetRole = String(target.role || '').toLowerCase();
  const isOwnerActor = req.adminRole === 'owner';

  if (!isOwnerActor) {
    if (targetRole !== 'kasir') {
      const err = new Error('Forbidden: Admin hanya dapat mengelola akun Kasir (tidak dapat mengakses atau mengubah akun Owner maupun Admin lain)');
      err.httpStatus = 403;
      throw err;
    }
    if (nextRole && String(nextRole).toLowerCase() !== 'kasir') {
      const err = new Error('Forbidden: hanya Owner yang dapat menetapkan role Admin atau Owner');
      err.httpStatus = 403;
      throw err;
    }
  }

  if (operation === 'delete' && String(target.id) === String(req.adminUser.id)) {
    const err = new Error('Forbidden: tidak dapat menghapus akun yang sedang digunakan sendiri');
    err.httpStatus = 403;
    throw err;
  }

  if (operation === 'status' && nextActive === false && String(target.id) === String(req.adminUser.id)) {
    const err = new Error('Forbidden: tidak dapat menonaktifkan akun yang sedang digunakan sendiri');
    err.httpStatus = 403;
    throw err;
  }

  // Last Active Owner Guard
  const threatensActiveOwner =
    targetRole === 'owner' &&
    target.is_active !== false &&
    (operation === 'delete' ||
      (operation === 'status' && nextActive === false) ||
      (operation === 'update' && nextRole && String(nextRole).toLowerCase() !== 'owner'));

  if (threatensActiveOwner) {
    const otherActiveOwners = accounts.filter(
      (a) =>
        String(a.id) !== String(target.id) &&
        String(a.role || '').toLowerCase() === 'owner' &&
        a.is_active !== false
    );
    if (otherActiveOwners.length === 0) {
      const err = new Error('Forbidden: tidak dapat menghapus, menonaktifkan, atau menurunkan role satu-satunya akun Owner yang aktif');
      err.httpStatus = 403;
      throw err;
    }
  }

  return target;
}

app.get('/api/accounts', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const { data, error } = await req.authClient.rpc('list_staff_accounts');
    if (error) throw error;

    const accounts = (data || []).map((acc) => ({
      id: acc.id,
      email: acc.email,
      name: acc.name,
      role: acc.role,
      roleLabel: formatRoleLabel(acc.role),
      avatarUrl: acc.avatar_url || '',
      isActive: acc.is_active !== false,
      createdAt: acc.created_at,
      lastSignInAt: acc.last_sign_in_at,
      isCurrentUser: acc.id === req.adminUser.id,
      isTest: isTestingAccountEmail(acc.email),
    }));

    res.json({ accounts });
  } catch (err) {
    console.error('GET /api/accounts error:', err);
    const mapped = mapAccountRpcError(err);
    res.status(mapped.status).json({ error: mapped.error });
  }
});

app.post('/api/accounts', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const name = String(req.body?.name || '').trim();
    const role = String(req.body?.role || 'kasir').trim().toLowerCase();

    if (req.adminRole !== 'owner' && role !== 'kasir') {
      return res.status(403).json({
        error: 'Forbidden: Admin hanya dapat membuat akun dengan role Kasir (khusus Owner untuk membuat akun Admin atau Owner)',
      });
    }

    const { data, error } = await req.authClient.rpc('admin_create_staff_account', {
      p_email: email,
      p_password: password,
      p_name: name,
      p_role: role,
    });
    if (error) throw error;

    await logStaffActivity(req.authClient, {
      action: 'account_created',
      category: 'account',
      description: `Membuat akun karyawan baru "${data.name}" (${data.email}) dengan role ${formatRoleLabel(data.role)}`,
      entityType: 'account',
      entityId: String(data.id),
      newValues: {
        name: data.name,
        email: data.email,
        role: data.role,
        is_active: true,
      },
    });

    res.status(201).json({
      success: true,
      account: {
        ...data,
        roleLabel: formatRoleLabel(data.role),
      },
    });
  } catch (err) {
    console.error('POST /api/accounts error:', err);
    const mapped = mapAccountRpcError(err);
    res.status(mapped.status).json({ error: mapped.error });
  }
});

app.put('/api/accounts/:id', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const userId = String(req.params.id || '').trim();
    const name = String(req.body?.name || '').trim();
    const role = String(req.body?.role || '').trim().toLowerCase();

    await assertCanManageTargetAccount(req, userId, { operation: 'update', nextRole: role });

    const { data, error } = await req.authClient.rpc('admin_update_staff_account', {
      p_user_id: userId,
      p_name: name,
      p_role: role,
    });
    if (error) throw error;

    const nameChanged = data.oldName !== data.name;
    const roleChanged = data.oldRole !== data.role;

    if (nameChanged || roleChanged) {
      const action = roleChanged ? 'account_role_changed' : 'account_updated';
      const description = roleChanged
        ? `Mengubah role akun "${data.name}" (${data.email}) dari ${formatRoleLabel(data.oldRole)} menjadi ${formatRoleLabel(data.role)}`
        : `Memperbarui informasi akun karyawan "${data.oldName}" menjadi "${data.name}" (${data.email})`;

      await logStaffActivity(req.authClient, {
        action,
        category: 'account',
        description,
        entityType: 'account',
        entityId: String(data.id),
        oldValues: {
          name: data.oldName,
          role: data.oldRole,
          email: data.email,
        },
        newValues: {
          name: data.name,
          role: data.role,
          email: data.email,
        },
      });
    }

    res.json({
      success: true,
      account: {
        id: data.id,
        email: data.email,
        name: data.name,
        role: data.role,
        roleLabel: formatRoleLabel(data.role),
      },
    });
  } catch (err) {
    console.error('PUT /api/accounts/:id error:', err);
    if (err.httpStatus) return res.status(err.httpStatus).json({ error: err.message });
    const mapped = mapAccountRpcError(err);
    res.status(mapped.status).json({ error: mapped.error });
  }
});

app.patch('/api/accounts/:id/status', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const userId = String(req.params.id || '').trim();
    if (req.body?.isActive === undefined) {
      return res.status(400).json({ error: 'Status isActive wajib diisi' });
    }
    const isActive = Boolean(req.body.isActive);

    await assertCanManageTargetAccount(req, userId, { operation: 'status', nextActive: isActive });

    const { data, error } = await req.authClient.rpc('admin_set_staff_active', {
      p_user_id: userId,
      p_is_active: isActive,
    });
    if (error) throw error;

    await logStaffActivity(req.authClient, {
      action: isActive ? 'account_activated' : 'account_deactivated',
      category: 'account',
      description: `${isActive ? 'Mengaktifkan kembali' : 'Menonaktifkan'} akun karyawan "${data.name}" (${data.email})`,
      entityType: 'account',
      entityId: String(data.id),
      oldValues: { name: data.name, email: data.email, is_active: !isActive },
      newValues: { name: data.name, email: data.email, is_active: isActive },
    });

    res.json({ success: true, account: data });
  } catch (err) {
    console.error('PATCH /api/accounts/:id/status error:', err);
    if (err.httpStatus) return res.status(err.httpStatus).json({ error: err.message });
    const mapped = mapAccountRpcError(err);
    res.status(mapped.status).json({ error: mapped.error });
  }
});

app.post('/api/accounts/:id/reset-password', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const userId = String(req.params.id || '').trim();
    const newPassword = String(req.body?.newPassword || '');

    await assertCanManageTargetAccount(req, userId, { operation: 'reset_password' });

    const { data, error } = await req.authClient.rpc('admin_reset_staff_password', {
      p_user_id: userId,
      p_new_password: newPassword,
    });
    if (error) throw error;

    await logStaffActivity(req.authClient, {
      action: 'password_reset',
      category: 'auth',
      description: `Mereset password akun karyawan "${data.name}" (${data.email})`,
      entityType: 'account',
      entityId: String(data.id),
      newValues: { target_name: data.name, target_email: data.email, target_role: data.role },
    });

    res.json({ success: true, message: `Password untuk ${data.name} berhasil direset.` });
  } catch (err) {
    console.error('POST /api/accounts/:id/reset-password error:', err);
    if (err.httpStatus) return res.status(err.httpStatus).json({ error: err.message });
    const mapped = mapAccountRpcError(err);
    res.status(mapped.status).json({ error: mapped.error });
  }
});

app.delete('/api/accounts/:id', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const userId = String(req.params.id || '').trim();

    await assertCanManageTargetAccount(req, userId, { operation: 'delete' });

    const { data, error } = await req.authClient.rpc('admin_delete_staff_account', {
      p_user_id: userId,
    });
    if (error) throw error;

    await logStaffActivity(req.authClient, {
      action: 'account_deleted',
      category: 'account',
      description: `Menghapus akun karyawan "${data.name}" (${data.email}, role ${formatRoleLabel(data.role)}). Riwayat aktivitas tetap tersimpan.`,
      entityType: 'account',
      entityId: String(data.id),
      oldValues: {
        name: data.name,
        email: data.email,
        role: data.role,
      },
    });

    res.json({ success: true, deleted: data });
  } catch (err) {
    console.error('DELETE /api/accounts/:id error:', err);
    if (err.httpStatus) return res.status(err.httpStatus).json({ error: err.message });
    const mapped = mapAccountRpcError(err);
    res.status(mapped.status).json({ error: mapped.error });
  }
});

// =========================================================================
// Employee Activity Log API (Riwayat Aktivitas — Owner & Admin only)
// =========================================================================
function formatWibDateTime(isoStr) {
  const dt = new Date(isoStr);
  if (Number.isNaN(dt.getTime())) return '-';
  const wib = new Date(dt.getTime() + WIB_OFFSET_MS);
  const d = String(wib.getUTCDate()).padStart(2, '0');
  const m = ID_MONTHS_SHORT[wib.getUTCMonth()] || '';
  const y = wib.getUTCFullYear();
  const hh = String(wib.getUTCHours()).padStart(2, '0');
  const mm = String(wib.getUTCMinutes()).padStart(2, '0');
  return `${d} ${m} ${y}, ${hh}:${mm} WIB`;
}

function escapeCsvCell(val) {
  let str = val === null || val === undefined ? '' : String(val);
  // Prevent CSV spreadsheet formula injection
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function mapActivityLog(row) {
  return {
    id: row.id,
    actorUserId: row.actor_user_id,
    actorName: row.actor_name_snapshot || 'Sistem',
    actorRole: row.actor_role_snapshot || 'unknown',
    actorRoleLabel: formatRoleLabel(row.actor_role_snapshot),
    action: row.action,
    category: row.category,
    status: row.status || 'success',
    description: row.description || '',
    entityType: row.entity_type || null,
    entityId: row.entity_id || null,
    oldValues: row.old_values || null,
    newValues: row.new_values || null,
    createdAt: row.created_at,
    timeWib: formatWibDateTime(row.created_at),
    isTest: isTestingActivityRow(row),
  };
}

app.get('/api/activity-logs/summary', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const todayKey = toWibDateKey(new Date());
    const startUtcIso = new Date(`${todayKey}T00:00:00.000+07:00`).toISOString();
    const endUtcIso = new Date(`${todayKey}T23:59:59.999+07:00`).toISOString();

    const [todayRes, recentRes] = await Promise.all([
      req.authClient
        .from('activity_logs')
        .select('id, action, category, status, actor_name_snapshot, actor_role_snapshot, description, created_at')
        .gte('created_at', startUtcIso)
        .lte('created_at', endUtcIso)
        .order('created_at', { ascending: false }),
      req.authClient
        .from('activity_logs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(8),
    ]);

    if (todayRes.error) throw todayRes.error;
    if (recentRes.error) throw recentRes.error;

    const todayLogs = todayRes.data || [];
    const totalToday = todayLogs.length;
    const loginsToday = todayLogs.filter((l) => l.action === 'login_success').length;
    const failedLoginsToday = todayLogs.filter((l) => l.action === 'login_failed').length;
    const posTransactionsToday = todayLogs.filter((l) => l.category === 'pos').length;
    const adminLogsToday = todayLogs.filter((l) => ['menu', 'category', 'account', 'system'].includes(l.category));
    const latestAdminRow =
      adminLogsToday[0] ||
      (recentRes.data || []).find((l) => ['menu', 'category', 'account', 'system'].includes(l.category)) ||
      null;

    res.json({
      dateKey: todayKey,
      dateLabel: formatDateKeyLabel(todayKey).fullLabel,
      totalToday,
      loginsToday,
      failedLoginsToday,
      posTransactionsToday,
      adminActionsToday: adminLogsToday.length,
      latestAdminAction: latestAdminRow ? mapActivityLog(latestAdminRow) : null,
      recentLogs: (recentRes.data || []).map(mapActivityLog),
    });
  } catch (err) {
    console.error('GET /api/activity-logs/summary error:', err);
    res.status(500).json({ error: 'Gagal memuat ringkasan aktivitas' });
  }
});

app.get('/api/activity-logs', requireAdmin, requireOwnerOrAdmin, async (req, res) => {
  try {
    const isCsv = String(req.query.export || '').toLowerCase() === 'csv';
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = isCsv ? 5000 : Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));

    const actorId = String(req.query.actorId || '').trim();
    const actorName = String(req.query.actorName || '').trim();
    const role = String(req.query.role || '').trim().toLowerCase();
    const category = String(req.query.category || '').trim().toLowerCase();
    const action = String(req.query.action || '').trim().toLowerCase();
    const status = String(req.query.status || '').trim().toLowerCase();
    const search = String(req.query.search || '').trim();
    const startDate = parseDateKeySafe(req.query.startDate);
    const endDate = parseDateKeySafe(req.query.endDate);

    let query = req.authClient
      .from('activity_logs')
      .select('*', { count: 'exact' })
      .order('created_at', { ascending: false });

    if (actorId) query = query.eq('actor_user_id', actorId);
    if (actorName) query = query.ilike('actor_name_snapshot', `%${actorName}%`);
    if (role && role !== 'all') query = query.eq('actor_role_snapshot', role);
    if (category && category !== 'all') query = query.eq('category', category);
    if (action && action !== 'all') query = query.eq('action', action);
    if (status && status !== 'all') query = query.eq('status', status);

    if (startDate) {
      const startIso = new Date(`${startDate}T00:00:00.000+07:00`).toISOString();
      query = query.gte('created_at', startIso);
    }
    if (endDate) {
      const endIso = new Date(`${endDate}T23:59:59.999+07:00`).toISOString();
      query = query.lte('created_at', endIso);
    }

    if (search) {
      const safeSearch = search.replace(/[%_,()]/g, ' ').trim();
      if (safeSearch) {
        query = query.or(
          `actor_name_snapshot.ilike.%${safeSearch}%,description.ilike.%${safeSearch}%,entity_id.ilike.%${safeSearch}%,action.ilike.%${safeSearch}%`
        );
      }
    }

    const from = isCsv ? 0 : (page - 1) * limit;
    const to = from + limit - 1;
    query = query.range(from, to);

    const { data, count, error } = await query;
    if (error) throw error;

    const items = (data || []).map(mapActivityLog);

    if (isCsv) {
      const headers = [
        'Waktu (WIB)',
        'Nama Karyawan',
        'Role',
        'Kategori',
        'Jenis Aktivitas',
        'Status',
        'Detail Aktivitas',
        'Entitas',
        'Nilai Sebelumnya',
        'Nilai Terbaru',
      ];
      const csvRows = [headers.map(escapeCsvCell).join(',')];
      items.forEach((it) => {
        const entityText = it.entityType ? `${it.entityType}${it.entityId ? '#' + it.entityId : ''}` : '-';
        csvRows.push(
          [
            it.timeWib,
            it.actorName,
            it.actorRoleLabel,
            it.category,
            it.action,
            it.status === 'failed' ? 'Gagal' : 'Berhasil',
            it.description,
            entityText,
            it.oldValues ? JSON.stringify(it.oldValues) : '',
            it.newValues ? JSON.stringify(it.newValues) : '',
          ]
            .map(escapeCsvCell)
            .join(',')
        );
      });
      const filename = `riwayat-aktivitas-dore-${toWibDateKey(new Date()) || 'export'}.csv`;
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return res.send('\uFEFF' + csvRows.join('\r\n'));
    }

    // Distinct actor list (for employee dropdown filter — includes deleted staff snapshots)
    const { data: actorRows } = await req.authClient
      .from('activity_logs')
      .select('actor_user_id, actor_name_snapshot, actor_role_snapshot')
      .order('created_at', { ascending: false })
      .limit(500);

    const actorMap = new Map();
    (actorRows || []).forEach((r) => {
      const key = r.actor_user_id || `name:${r.actor_name_snapshot}`;
      if (!actorMap.has(key) && r.actor_name_snapshot) {
        actorMap.set(key, {
          id: r.actor_user_id || null,
          name: r.actor_name_snapshot,
          role: r.actor_role_snapshot || 'unknown',
          roleLabel: formatRoleLabel(r.actor_role_snapshot),
        });
      }
    });

    const total = Number(count || 0);
    const totalPages = Math.max(1, Math.ceil(total / limit));

    res.json({
      items,
      total,
      page,
      limit,
      totalPages,
      actors: Array.from(actorMap.values()),
    });
  } catch (err) {
    console.error('GET /api/activity-logs error:', err);
    res.status(500).json({ error: 'Gagal memuat riwayat aktivitas karyawan' });
  }
});

// =========================================================================
// Centralized Notification Center API (DORE POS — Role-Scoped & Per-User State)
// =========================================================================
const NOTIFICATION_CATEGORIES_OWNER_ADMIN = [
  'orders',
  'payments',
  'inventory',
  'system',
  'accounts',
  'employee_activities',
  'security',
  'feedback',
];
const NOTIFICATION_CATEGORIES_KASIR = ['orders', 'payments', 'inventory', 'system'];
const NOTIFICATION_SEVERITIES = new Set(['info', 'success', 'warning', 'error']);

function getAllowedNotificationCategories(role) {
  return OWNER_ADMIN_ROLES.has(role)
    ? NOTIFICATION_CATEGORIES_OWNER_ADMIN
    : NOTIFICATION_CATEGORIES_KASIR;
}

function mapNotificationRow(row, stateRow) {
  const roles = Array.isArray(row.target_roles) ? row.target_roles : ['owner', 'admin', 'kasir'];
  return {
    id: row.id,
    category: row.category,
    severity: row.severity || 'info',
    title: row.title || 'Notifikasi DORE POS',
    message: row.message || '',
    entityType: row.entity_type || null,
    entityId: row.entity_id || null,
    targetRoles: roles,
    isOwnerOnly: roles.length === 1 && roles[0] === 'owner',
    metadata: row.metadata || {},
    isRead: Boolean(stateRow?.is_read),
    readAt: stateRow?.read_at || null,
    isCleared: Boolean(stateRow?.is_deleted),
    createdAt: row.created_at,
    timeWib: formatWibDateTime(row.created_at),
  };
}

// Public-safe Realtime client config for authenticated staff (NEVER exposes service role key)
app.get('/api/realtime-config', requireAdmin, (req, res) => {
  res.json({
    supabaseUrl: SUPABASE_URL,
    supabasePublicKey: SUPABASE_PUBLIC_KEY,
  });
});

// Helper: fetch role-visible notifications + current user's personal read/clear state (RLS enforced)
async function fetchUserNotificationsWithState(authClient, userId, { maxRows = 500, includeCleared = false } = {}) {
  const [notifRes, stateRes] = await Promise.all([
    authClient
      .from('notifications')
      .select('id, category, severity, title, message, entity_type, entity_id, target_roles, metadata, created_at')
      .order('created_at', { ascending: false })
      .limit(maxRows),
    authClient
      .from('notification_user_states')
      .select('notification_id, is_read, read_at, is_deleted')
      .eq('user_id', userId),
  ]);

  if (notifRes.error) throw notifRes.error;
  if (stateRes.error) throw stateRes.error;

  const stateByNotifId = new Map();
  (stateRes.data || []).forEach((s) => {
    stateByNotifId.set(s.notification_id, s);
  });

  const visible = [];
  (notifRes.data || []).forEach((row) => {
    const st = stateByNotifId.get(row.id);
    if (!includeCleared && st && st.is_deleted) return;
    visible.push(mapNotificationRow(row, st));
  });

  return visible;
}

app.get('/api/notifications/unread-count', requireAdmin, async (req, res) => {
  try {
    const visible = await fetchUserNotificationsWithState(req.authClient, req.adminUser.id, { maxRows: 500, includeCleared: false });
    const unreadCount = visible.filter((n) => !n.isRead).length;
    res.json({ unreadCount });
  } catch (err) {
    console.error('GET /api/notifications/unread-count error:', err);
    res.status(500).json({ error: 'Gagal memuat jumlah notifikasi belum dibaca' });
  }
});

app.get('/api/notifications', requireAdmin, async (req, res) => {
  try {
    const allowedCategories = getAllowedNotificationCategories(req.adminRole);
    const category = String(req.query.category || 'all').trim().toLowerCase();
    const status = String(req.query.status || 'all').trim().toLowerCase();
    const severity = String(req.query.severity || 'all').trim().toLowerCase();
    const search = String(req.query.search || '').trim().toLowerCase();
    const includeCleared = req.adminRole === 'owner' && String(req.query.includeCleared || '').toLowerCase() === 'true';
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));

    // Strict backend role enforcement: reject direct API access to unauthorized categories
    if (category !== 'all' && !allowedCategories.includes(category)) {
      return res.status(403).json({
        error: `Akses ditolak: kategori notifikasi "${category}" tidak diizinkan untuk role ${formatRoleLabel(req.adminRole)}.`,
      });
    }

    const visible = await fetchUserNotificationsWithState(req.authClient, req.adminUser.id, {
      maxRows: 500,
      includeCleared,
    });
    const todayKey = toWibDateKey(new Date());

    const activeNonCleared = visible.filter((n) => !n.isCleared);
    const unreadCount = activeNonCleared.filter((n) => !n.isRead).length;
    const alertsCount = visible.filter((n) => n.severity === 'warning' || n.severity === 'error').length;
    const todayCount = visible.filter((n) => toWibDateKey(n.createdAt) === todayKey).length;

    let filtered = visible;
    if (category !== 'all') {
      filtered = filtered.filter((n) => n.category === category);
    }
    if (status === 'unread') {
      filtered = filtered.filter((n) => !n.isRead && !n.isCleared);
    } else if (status === 'read') {
      filtered = filtered.filter((n) => n.isRead);
    }
    if (severity !== 'all' && NOTIFICATION_SEVERITIES.has(severity)) {
      filtered = filtered.filter((n) => n.severity === severity);
    }
    if (search) {
      filtered = filtered.filter((n) => {
        const hay = `${n.title} ${n.message} ${n.entityId || ''} ${n.category} ${n.metadata?.customerName || ''}`.toLowerCase();
        return hay.includes(search);
      });
    }

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const safePage = Math.min(page, totalPages);
    const startIdx = (safePage - 1) * limit;
    const items = filtered.slice(startIdx, startIdx + limit);

    res.json({
      items,
      total,
      unreadCount,
      summary: {
        total: visible.length,
        unread: unreadCount,
        alerts: alertsCount,
        today: todayCount,
      },
      page: safePage,
      limit,
      totalPages,
      allowedCategories,
      canViewGlobalArchive: req.adminRole === 'owner',
    });
  } catch (err) {
    console.error('GET /api/notifications error:', err);
    res.status(500).json({ error: 'Gagal memuat notifikasi DORE POS' });
  }
});

app.patch('/api/notifications/:id/read', requireAdmin, async (req, res) => {
  try {
    const notifId = String(req.params.id || '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(notifId)) {
      return res.status(400).json({ error: 'ID notifikasi tidak valid' });
    }
    const isRead = req.body?.isRead !== undefined ? Boolean(req.body.isRead) : true;
    const nowIso = new Date().toISOString();

    const { error } = await req.authClient
      .from('notification_user_states')
      .upsert(
        {
          notification_id: notifId,
          user_id: req.adminUser.id,
          is_read: isRead,
          read_at: isRead ? nowIso : null,
          is_deleted: false,
          updated_at: nowIso,
        },
        { onConflict: 'notification_id,user_id' }
      );

    if (error) {
      if (error.code === '42501') {
        return res.status(403).json({ error: 'Notifikasi tidak dapat diakses oleh role Anda' });
      }
      if (error.code === '23503') {
        return res.status(404).json({ error: 'Notifikasi tidak ditemukan' });
      }
      throw error;
    }

    res.json({ success: true, id: notifId, isRead });
  } catch (err) {
    console.error('PATCH /api/notifications/:id/read error:', err);
    res.status(500).json({ error: 'Gagal memperbarui status baca notifikasi' });
  }
});

app.post('/api/notifications/mark-all-read', requireAdmin, async (req, res) => {
  try {
    const category = req.body?.category ? String(req.body.category).trim().toLowerCase() : null;
    const { data, error } = await req.authClient.rpc('notif_mark_all_read', {
      p_category: category && category !== 'all' ? category : null,
    });
    if (error) throw error;
    res.json({ success: true, updatedCount: Number(data || 0) });
  } catch (err) {
    console.error('POST /api/notifications/mark-all-read error:', err);
    res.status(500).json({ error: 'Gagal menandai semua notifikasi sebagai dibaca' });
  }
});

app.delete('/api/notifications/:id', requireAdmin, async (req, res) => {
  try {
    const notifId = String(req.params.id || '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(notifId)) {
      return res.status(400).json({ error: 'ID notifikasi tidak valid' });
    }
    const nowIso = new Date().toISOString();

    const { error } = await req.authClient
      .from('notification_user_states')
      .upsert(
        {
          notification_id: notifId,
          user_id: req.adminUser.id,
          is_read: true,
          read_at: nowIso,
          is_deleted: true,
          deleted_at: nowIso,
          updated_at: nowIso,
        },
        { onConflict: 'notification_id,user_id' }
      );

    if (error) {
      if (error.code === '42501') {
        return res.status(403).json({ error: 'Notifikasi tidak dapat dihapus oleh role Anda' });
      }
      if (error.code === '23503') {
        return res.status(404).json({ error: 'Notifikasi tidak ditemukan' });
      }
      throw error;
    }

    res.json({ success: true, id: notifId });
  } catch (err) {
    console.error('DELETE /api/notifications/:id error:', err);
    res.status(500).json({ error: 'Gagal menghapus notifikasi' });
  }
});

app.post('/api/notifications/clear-read', requireAdmin, async (req, res) => {
  try {
    const { data, error } = await req.authClient.rpc('notif_clear_read');
    if (error) throw error;
    res.json({ success: true, clearedCount: Number(data || 0) });
  } catch (err) {
    console.error('POST /api/notifications/clear-read error:', err);
    res.status(500).json({ error: 'Gagal membersihkan notifikasi yang sudah dibaca' });
  }
});

function getLocalIpAddress() {
  const interfaces = os.networkInterfaces();
  for (const iface of Object.values(interfaces)) {
    for (const info of iface || []) {
      if (info.family === 'IPv4' && !info.internal) {
        return info.address;
      }
    }
  }
  return null;
}

// 404 Catch-All Handler (JSON for /api/*, redirect to error.html for web pages)
app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Endpoint tidak ditemukan' });
  }
  return res.redirect(302, '/error.html?reason=not-found');
});

// Global Error Handler (JSON for /api/*, redirect to error.html for web pages)
app.use((err, req, res, next) => {
  console.error('Unhandled server error:', err);
  if (res.headersSent) return next(err);
  if (req.path.startsWith('/api/')) {
    return res.status(500).json({ error: 'Terjadi kesalahan pada server' });
  }
  return res.redirect(302, '/error.html?reason=server-error');
});

if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => {
    const localIp = getLocalIpAddress();
    console.log(`\n======================================================`);
    console.log(`☕ DORE Coffee & Pastry POS Server running on port ${PORT}`);
    console.log(`📱 Customer (Local) : http://localhost:${PORT}/?table=04`);
    console.log(`🖥️ Cashier  (Local) : http://localhost:${PORT}/admin.html`);
    if (localIp) {
      console.log(`------------------------------------------------------`);
      console.log(`📶 Customer (Wi-Fi) : http://${localIp}:${PORT}/?table=04`);
      console.log(`📶 Cashier  (Wi-Fi) : http://${localIp}:${PORT}/admin.html`);
    }
    console.log(`======================================================\n`);
  });
}

module.exports = app;
