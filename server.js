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
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Helper mappers (snake_case DB <-> camelCase API)
function mapProduct(p) {
  return {
    id: p.id,
    category: p.category,
    name: p.name,
    price: p.price,
    description: p.description || '',
    badge: p.badge || '',
    isDrink: Boolean(p.is_drink),
    image: p.image || '',
    isAvailable: p.is_available !== false,
  };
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
      realtime: { transport: ws },
    });
    const { data, error } = await authClient.auth.getUser(token);
    if (error || !data?.user) {
      return res.status(401).json({ error: 'Sesi tidak valid atau sudah berakhir' });
    }
    req.adminUser = data.user;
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

// 1. Menu API (Public)
app.get('/api/menu', async (req, res) => {
  try {
    const [settingsRes, catRes, prodRes, addonRes] = await Promise.all([
      supabase.from('store_settings').select('*').eq('id', 'default').maybeSingle(),
      supabase.from('categories').select('*').order('sort_order', { ascending: true }),
      supabase.from('products').select('*').eq('is_available', true).order('id', { ascending: true }),
      supabase.from('addons').select('*'),
    ]);

    if (catRes.error) throw catRes.error;
    if (prodRes.error) throw prodRes.error;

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
      categories: catRes.data || [],
      products: (prodRes.data || []).map(mapProduct),
      addons: addonRes.data || [],
    });
  } catch (err) {
    console.error('GET /api/menu error:', err);
    res.status(500).json({ error: 'Gagal memuat menu dari database' });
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
    const processedItems = items.map((item) => {
      const itemSubtotal =
        (item.price || 0) * (item.quantity || 1) +
        (item.addonsTotal || 0) * (item.quantity || 1);
      subtotal += itemSubtotal;
      return {
        productId: item.productId,
        name: item.name,
        price: item.price,
        quantity: item.quantity || 1,
        temperature: item.temperature || '-',
        sugar: item.sugar || '-',
        addons: item.addons || [],
        notes: item.notes || '',
        subtotal: itemSubtotal,
      };
    });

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
      time_string: timeString,
      created_at: now.toISOString(),
    };

    const { error } = await supabase
      .from('orders')
      .insert(insertRow);

    if (error) throw error;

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

    const mapped = mapOrder(updated);
    broadcastEvent('order_paid', mapped);
    res.json(mapped);
  } catch (err) {
    console.error('POST /api/orders/:id/pay error:', err);
    res.status(500).json({ error: 'Gagal memproses pembayaran' });
  }
});

// Product Management (Admin only)
app.post('/api/products', requireAdmin, async (req, res) => {
  try {
    const { id, name, category, price, description, badge, isDrink, image } = req.body;

    if (id) {
      const { data, error } = await req.db
        .from('products')
        .update({
          name,
          category,
          price: Number(price),
          description: description || '',
          badge: badge || '',
          is_drink: Boolean(isDrink),
          image: image || '',
        })
        .eq('id', Number(id))
        .select()
        .single();

      if (error) throw error;
      return res.json(mapProduct(data));
    }

    const { data, error } = await req.db
      .from('products')
      .insert({
        name,
        category,
        price: Number(price),
        description: description || '',
        badge: badge || '',
        is_drink: Boolean(isDrink),
        image: image || 'https://images.unsplash.com/photo-1514432324607-a09d9b4aefdd?w=400',
      })
      .select()
      .single();

    if (error) throw error;
    res.status(201).json(mapProduct(data));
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

// Auth API (Supabase Auth)
app.post('/api/auth/login', async (req, res) => {
  const email = (req.body.email || req.body.username || '').trim();
  const password = (req.body.password || '').trim();

  if (!email || !password) {
    return res.status(400).json({ success: false, error: 'Email dan password wajib diisi' });
  }

  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error || !data?.session) {
      return res.status(401).json({
        success: false,
        error: 'Email atau password salah',
      });
    }

    res.json({
      success: true,
      token: data.session.access_token,
      user: {
        id: data.user.id,
        email: data.user.email,
        name: data.user.user_metadata?.name || data.user.email.split('@')[0],
        role: 'admin',
        shift: data.user.user_metadata?.shift || 'Kasir / Owner',
      },
    });
  } catch (err) {
    console.error('POST /api/auth/login error:', err);
    res.status(500).json({ success: false, error: 'Gagal menghubungi server autentikasi' });
  }
});

app.get('/api/auth/me', requireAdmin, (req, res) => {
  res.json({
    authenticated: true,
    user: {
      id: req.adminUser.id,
      email: req.adminUser.email,
      name: req.adminUser.user_metadata?.name || req.adminUser.email.split('@')[0],
      role: 'admin',
    },
  });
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
