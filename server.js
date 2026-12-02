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
const SUPABASE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  '';
const SUPABASE_PUBLIC_KEY =
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  SUPABASE_KEY;

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  realtime: { transport: ws },
});

app.use(cors());
app.use(express.json({ limit: '8mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Helper mappers (snake_case DB <-> camelCase API)
function mapProduct(p) {
  const stock = p.stock !== undefined && p.stock !== null ? Number(p.stock) : 0;
  const lowStockThreshold =
    p.low_stock_threshold !== undefined && p.low_stock_threshold !== null
      ? Number(p.low_stock_threshold)
      : 5;
  const isAvailable = p.is_available !== false;
  return {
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
  };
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
    subtotal: o.subtotal,
    tax: o.tax,
    total: o.total,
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
const ALLOWED_STAFF_ROLES = new Set(['admin', 'kasir']);

function getTrustedStaffRole(user) {
  const role = String(user?.app_metadata?.role || '').trim().toLowerCase();
  return ALLOWED_STAFF_ROLES.has(role) ? role : null;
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
    shift: String(meta.shift || '').trim() || (role === 'kasir' ? 'Kasir' : 'Kasir / Owner'),
    avatarUrl: String(meta.avatar_url || '').trim(),
    avatarPath: String(meta.avatar_path || '').trim(),
  };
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
        error: 'Akses ditolak: akun ini tidak memiliki role admin atau kasir.',
      });
    }

    req.adminUser = data.user;
    req.adminRole = trustedRole;
    req.adminToken = token;
    req.db = process.env.SUPABASE_SERVICE_ROLE_KEY ? supabase : authClient;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Gagal memverifikasi sesi admin' });
  }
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
      settings: {
        storeName: s.store_name || 'DORE Coffee & Pastry',
        tagline: s.tagline || '',
        address: s.address || '',
        phone: s.phone || '',
        taxPercent: Number(s.tax_percent || 0),
        servicePercent: Number(s.service_percent || 0),
      },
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

    const s = settingsRes.data || {};
    res.json({
      settings: {
        storeName: s.store_name || 'DORE Coffee & Pastry',
        tagline: s.tagline || '',
        address: s.address || '',
        phone: s.phone || '',
        taxPercent: Number(s.tax_percent || 0),
        servicePercent: Number(s.service_percent || 0),
      },
      categories: allCats.map((c) => mapCategory(c, c.id === 'all' ? allProds.length : (countByCat[c.id] || 0))),
      products: allProds.map(mapProduct),
      addons: addonRes.data || [],
    });
  } catch (err) {
    console.error('GET /api/admin/menu error:', err);
    res.status(500).json({ error: 'Gagal memuat menu admin dari database' });
  }
});

// 2. Tables API (Public)
app.get('/api/tables', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('cafe_tables')
      .select('*')
      .order('number', { ascending: true });
    if (error) throw error;
    res.json(data || []);
  } catch (err) {
    console.error('GET /api/tables error:', err);
    res.status(500).json({ error: 'Gagal memuat daftar meja' });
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
          .select('id, name, category, stock, is_available')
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
    }

    const tax = Math.round(subtotal * 0.1);
    const total = subtotal + tax;
    const tableNumber = table ? String(table).padStart(2, '0') : '00';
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
      total,
      special_instructions: req.body.specialInstructions || '',
      status: 'pending',
      payment_status: paymentStatus,
      payment_method: paymentMethod || 'Cash',
      stock_deducted: false,
      time_string: timeString,
      created_at: now.toISOString(),
    };

    const { error } = await supabase
      .from('orders')
      .insert(insertRow);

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
    res.json(mapped);
  } catch (err) {
    console.error('POST /api/orders/:id/pay error:', err);
    res.status(500).json({ error: 'Gagal memproses pembayaran' });
  }
});

// Upload Product Image to Supabase Storage (Admin only)
app.post('/api/products/upload-image', requireAdmin, async (req, res) => {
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

  if (body.isDrink !== undefined) updateObj.is_drink = Boolean(body.isDrink);
  if (body.isAvailable !== undefined) updateObj.is_available = Boolean(body.isAvailable);
  if (stock !== undefined) updateObj.stock = stock;
  if (lowStockThreshold !== undefined) updateObj.low_stock_threshold = lowStockThreshold;

  return { data: updateObj };
}

// Product Management (Admin only)
app.put('/api/products/:id', requireAdmin, async (req, res) => {
  try {
    const productId = Number(req.params.id);
    if (!Number.isInteger(productId) || productId <= 0) {
      return res.status(400).json({ error: 'ID produk tidak valid' });
    }

    const validated = validateProductPayload(req.body || {}, true);
    if (validated.error) return res.status(400).json({ error: validated.error });

    // Validasi kategori ada di database & tidak pindah ke kategori nonaktif
    const [existingProdRes, targetCatRes] = await Promise.all([
      req.db.from('products').select('id, category').eq('id', productId).maybeSingle(),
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

    const { data, error } = await req.db
      .from('products')
      .update(validated.data)
      .eq('id', productId)
      .select()
      .maybeSingle();

    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Produk tidak ditemukan' });

    const mapped = mapProduct(data);
    broadcastEvent('menu_updated', { reason: 'product_edited', productId: mapped.id });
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

    const mapped = mapProduct(updated);
    broadcastEvent('menu_updated', { reason: 'stock_updated', productId: mapped.id, stock: mapped.stock });
    res.json(mapped);
  } catch (err) {
    console.error('PATCH /api/products/:id/stock error:', err);
    res.status(500).json({ error: 'Gagal memperbarui stok menu' });
  }
});

app.post('/api/products', requireAdmin, async (req, res) => {
  try {
    const { id } = req.body || {};
    const validated = validateProductPayload(req.body || {}, Boolean(id));
    if (validated.error) return res.status(400).json({ error: validated.error });

    if (id) {
      const { data, error } = await req.db
        .from('products')
        .update(validated.data)
        .eq('id', Number(id))
        .select()
        .single();

      if (error) throw error;
      const mapped = mapProduct(data);
      broadcastEvent('menu_updated', { reason: 'product_edited', productId: mapped.id });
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
    const mapped = mapProduct(data);
    broadcastEvent('menu_updated', { reason: 'product_created', productId: mapped.id });
    res.status(201).json(mapped);
  } catch (err) {
    console.error('POST /api/products error:', err);
    res.status(500).json({ error: 'Gagal menyimpan produk' });
  }
});

app.delete('/api/products/:id', requireAdmin, async (req, res) => {
  try {
    const { error } = await req.db
      .from('products')
      .delete()
      .eq('id', Number(req.params.id));
    if (error) throw error;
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

app.post('/api/categories', requireAdmin, async (req, res) => {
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
    res.status(201).json(mapped);
  } catch (err) {
    console.error('POST /api/categories error:', err);
    res.status(500).json({ error: 'Gagal menambahkan kategori' });
  }
});

app.put('/api/categories/:id', requireAdmin, async (req, res) => {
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

    const { data: allCats, error: fetchErr } = await req.db.from('categories').select('id, name');
    if (fetchErr) throw fetchErr;

    const existingList = allCats || [];
    if (!existingList.some((c) => c.id === catId)) {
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
    res.json(mapped);
  } catch (err) {
    console.error('PUT /api/categories/:id error:', err);
    res.status(500).json({ error: 'Gagal memperbarui kategori' });
  }
});

app.patch('/api/categories/:id/status', requireAdmin, async (req, res) => {
  try {
    const catId = String(req.params.id || '').trim();
    if (!catId || catId === 'all') {
      return res.status(400).json({ error: 'Kategori sistem tidak dapat dinonaktifkan' });
    }
    if (req.body?.isActive === undefined) {
      return res.status(400).json({ error: 'Status isActive wajib diisi' });
    }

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
    res.json(mapped);
  } catch (err) {
    console.error('PATCH /api/categories/:id/status error:', err);
    res.status(500).json({ error: 'Gagal mengubah status kategori' });
  }
});

app.delete('/api/categories/:id', requireAdmin, async (req, res) => {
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
    res.json({ success: true, id: catId, name: existing.name });
  } catch (err) {
    console.error('DELETE /api/categories/:id error:', err);
    res.status(500).json({ error: 'Gagal menghapus kategori' });
  }
});

// Reports API (Admin only)
app.get('/api/reports/daily', requireAdmin, async (req, res) => {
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

// Sales Analytics API (Admin only, real database data filtered by WIB period)
app.get('/api/reports/analytics', requireAdmin, async (req, res) => {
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
      req.db.from('products').select('id, name, category'),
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
    productsList.forEach((p) => {
      if (p.id != null) productCatById[String(p.id)] = p.category || 'lainnya';
      if (p.name) productCatByName[String(p.name).trim().toLowerCase()] = p.category || 'lainnya';
    });

    // Summary stats (pendapatan hanya dari transaksi yang sudah dibayar)
    const totalOrders = ordersList.length;
    const paidOrders = ordersList.filter((o) => o.payment_status === 'paid');
    const paidCount = paidOrders.length;
    const unpaidCount = totalOrders - paidCount;
    const totalRevenue = paidOrders.reduce((sum, o) => sum + Number(o.total || 0), 0);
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
    }));

    ordersList.forEach((o) => {
      const isPaid = o.payment_status === 'paid';
      const orderTotal = Number(o.total || 0);
      const dKey = toWibDateKey(o.created_at);
      const hr = toWibHour(o.created_at);

      if (dKey && dailyMap[dKey]) {
        dailyMap[dKey].transactions += 1;
        if (isPaid) {
          dailyMap[dKey].paidTransactions += 1;
          dailyMap[dKey].revenue += orderTotal;
        }
      }

      if (hr !== null && hourlyTrend[hr]) {
        hourlyTrend[hr].transactions += 1;
        if (isPaid) {
          hourlyTrend[hr].paidTransactions += 1;
          hourlyTrend[hr].revenue += orderTotal;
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

    // Category breakdown & Top Menus (hanya dari transaksi yang sudah dibayar)
    const catMap = {};
    const menuMap = {};
    let totalItemRevenue = 0;

    paidOrders.forEach((o) => {
      (o.items || []).forEach((item) => {
        const qty = Number(item.quantity || 1);
        const itemRevenue =
          item.subtotal !== undefined && item.subtotal !== null
            ? Number(item.subtotal)
            : Number(item.price || 0) * qty;
        const itemName = String(item.name || 'Menu Lainnya').trim();
        const itemNameLower = itemName.toLowerCase();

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
      .sort((a, b) => b.qty - a.qty || b.revenue - a.revenue)
      .slice(0, 5);
    const topMenusByRevenue = [...menuEntries]
      .sort((a, b) => b.revenue - a.revenue || b.qty - a.qty)
      .slice(0, 5);

    const periodLabels = {
      today: `Hari Ini (${formatDateKeyLabel(todayKey).fullLabel})`,
      '7d': `7 Hari Terakhir (${formatDateKeyLabel(startKey).shortLabel} – ${formatDateKeyLabel(endKey).shortLabel})`,
      '30d': `30 Hari Terakhir (${formatDateKeyLabel(startKey).shortLabel} – ${formatDateKeyLabel(endKey).shortLabel})`,
      custom:
        startKey === endKey
          ? formatDateKeyLabel(startKey).fullLabel
          : `${formatDateKeyLabel(startKey).shortLabel} – ${formatDateKeyLabel(endKey).shortLabel}`,
    };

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

app.get('/api/feedback', requireAdmin, async (req, res) => {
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
      }))
    );
  } catch (err) {
    res.status(500).json({ error: 'Gagal memuat ulasan' });
  }
});

// Auth API (Supabase Auth — strictly requires app_metadata.role IN ('admin', 'kasir'))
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
      return res.status(401).json({
        success: false,
        error: 'Email atau password salah',
      });
    }

    const trustedRole = getTrustedStaffRole(data.user);
    if (!trustedRole) {
      return res.status(403).json({
        success: false,
        error: 'Akses ditolak: akun ini tidak memiliki role admin atau kasir.',
      });
    }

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

    res.json({
      success: true,
      user: formatStaffUser(updatedUser),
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

    res.json({
      success: true,
      message: 'Password berhasil diubah.',
      token: newSessionData?.session?.access_token || req.adminToken,
    });
  } catch (err) {
    console.error('POST /api/auth/change-password error:', err);
    res.status(err.status || 500).json({ error: err.message || 'Gagal mengubah password' });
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
