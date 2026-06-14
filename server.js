// ShopZone Backend Server for Real-time Multi-device Sync
const express = require('express');
const cors = require('cors');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const fs = require('fs');
const os = require('os');

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// ============================
// Persistence layer
// On Render's free tier the local filesystem resets on every restart,
// redeploy, or spin-down, so a JSON file alone isn't safe for production.
// If DATABASE_URL is set (e.g. a free Neon Postgres database), shop data is
// stored there instead and survives restarts. Without it, falls back to a
// local JSON file for local development.
// ============================
const DATABASE_URL = process.env.DATABASE_URL || '';
const usePostgres = !!DATABASE_URL;

let pool = null;
if (usePostgres) {
  const { Pool } = require('pg');
  pool = new Pool({
    connectionString: DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
}

// Only used when DATABASE_URL is not set (local development).
const DATA_FILE = path.join(__dirname, 'shop-data.json');

const DEFAULT_DATA = {
  products: [
    { id: 1, name: 'Samsung Galaxy S24', category: 'Electronics', price: 4500, stock: 15, desc: 'Latest Samsung flagship with AI features and stunning display.', emoji: '📱', image: '' },
    { id: 2, name: 'Running Sneakers', category: 'Sports', price: 320, stock: 50, desc: 'Premium cushioned running shoes for all terrains. Lightweight and durable.', emoji: '👟', image: '' },
    { id: 3, name: 'Wireless Earbuds', category: 'Electronics', price: 280, stock: 30, desc: 'True wireless earbuds with 24hr battery and active noise cancellation.', emoji: '🎧', image: '' },
    { id: 4, name: 'Shea Butter Cream', category: 'Health & Beauty', price: 45, stock: 100, desc: 'Natural Ghana shea butter moisturizer for soft and radiant skin.', emoji: '🧴', image: '' },
  ],
  orders: [],
  customers: [],
  suppliers: [],
};

// Admin credentials (override via environment variables in production)
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'Nii';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '11223344';

// Middleware
const allowedOrigin = process.env.CORS_ORIGIN || '';
const corsOptions = allowedOrigin ? { origin: allowedOrigin } : {};
app.use(cors(corsOptions));
app.use(express.json({ limit: '50kb' }));
app.use(express.static(path.join(__dirname)));

// shopData is populated at startup by start() below, once the persistence
// layer has finished loading. It is the in-memory source of truth used by
// every handler; saveShopData() persists it after each mutation.
let shopData = JSON.parse(JSON.stringify(DEFAULT_DATA));

async function ensureSchema() {
  if (!usePostgres) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS shop_state (
      id INTEGER PRIMARY KEY,
      data JSONB NOT NULL
    )
  `);
}

async function loadShopData() {
  if (usePostgres) {
    try {
      const result = await pool.query('SELECT data FROM shop_state WHERE id = 1');
      if (result.rows.length > 0) {
        const parsed = result.rows[0].data;
        return {
          products: parsed.products || DEFAULT_DATA.products,
          orders: parsed.orders || [],
          customers: parsed.customers || [],
          suppliers: parsed.suppliers || [],
        };
      }
    } catch (err) {
      console.error('Failed to load shop data from database, using defaults:', err.message);
    }
    return JSON.parse(JSON.stringify(DEFAULT_DATA));
  }

  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = fs.readFileSync(DATA_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      return {
        products: parsed.products || DEFAULT_DATA.products,
        orders: parsed.orders || [],
        customers: parsed.customers || [],
        suppliers: parsed.suppliers || [],
      };
    }
  } catch (err) {
    console.error('Failed to load shop data, using defaults:', err.message);
  }
  return JSON.parse(JSON.stringify(DEFAULT_DATA));
}

function saveShopData() {
  if (usePostgres) {
    pool.query(
      `INSERT INTO shop_state (id, data) VALUES (1, $1)
       ON CONFLICT (id) DO UPDATE SET data = $1`,
      [JSON.stringify(shopData)]
    ).catch((err) => {
      console.error('Failed to persist shop data to database:', err.message);
    });
    return;
  }

  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(shopData, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to persist shop data:', err.message);
  }
}

// Store active WebSocket connections
const clients = new Set();

// ============================
// WebSocket Handlers
// ============================
wss.on('connection', (ws, req) => {
  const origin = req.headers.origin;
  if (allowedOrigin && origin !== allowedOrigin) {
    console.log('Rejected WebSocket connection from origin:', origin);
    ws.close(1008, 'Origin not allowed');
    return;
  }

  clients.add(ws);
  console.log('Client connected. Total clients:', clients.size);

  ws.send(JSON.stringify({ type: 'init', data: shopData }));

  ws.on('message', (data) => {
    try {
      const message = JSON.parse(data);
      handleMessage(message, ws);
    } catch (err) {
      console.error('WebSocket message error:', err);
    }
  });

  ws.on('close', () => {
    clients.delete(ws);
    console.log('Client disconnected. Total clients:', clients.size);
  });

  ws.on('error', (err) => {
    console.error('WebSocket error:', err);
  });
});

function handleMessage(message) {
  const { type, data } = message;

  if (type === 'order') {
    addOrder(data);
  } else if (type === 'order_status_update') {
    updateOrderStatus(data?.id, data?.status);
  } else if (type === 'product_update') {
    upsertProduct(data);
  } else if (type === 'product_delete') {
    deleteProduct(data?.id);
  } else if (type === 'customer_update') {
    addCustomer(data);
  }
}

function broadcastToAll(message) {
  const payload = JSON.stringify(message);
  clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
}

function broadcastFullState() {
  saveShopData();
  broadcastToAll({ type: 'full_update', data: shopData });
}

function findOrderById(id) {
  const normalizedId = String(id || '');
  return shopData.orders.find((order) => String(order.id) === normalizedId);
}

function normalizeOrder(order) {
  return {
    id: order.id || `ORD-${Date.now()}`,
    productId: Number(order.productId) || null,
    productName: order.productName || '',
    category: order.category || '',
    qty: Number(order.qty) || 1,
    unitPrice: Number(order.unitPrice) || 0,
    total: Number(order.total) || 0,
    customerName: order.customerName || '',
    phone: order.phone || '',
    address: order.address || '',
    notes: order.notes || '',
    date: order.date || new Date().toISOString(),
    status: order.status || 'new',
  };
}

function addOrder(rawOrder) {
  const order = normalizeOrder(rawOrder);

  if (findOrderById(order.id)) {
    console.log('Duplicate order ignored:', order.id);
    return order;
  }

  shopData.orders.push(order);

  const pidx = shopData.products.findIndex((p) => p.id === order.productId);
  if (pidx !== -1) {
    shopData.products[pidx].stock = Math.max(0, shopData.products[pidx].stock - order.qty);
  }

  saveShopData();
  broadcastToAll({ type: 'order_update', data: shopData.orders });
  broadcastToAll({ type: 'products_update', data: shopData.products });
  console.log('Order placed:', order.id);
  return order;
}

function updateOrderStatus(id, status) {
  const order = findOrderById(id);
  if (!order) return null;

  order.status = status || order.status;
  saveShopData();
  broadcastToAll({ type: 'order_update', data: shopData.orders });
  console.log('Order status updated:', order.id, order.status);
  return order;
}

function upsertProduct(product) {
  if (!product || product.id == null) return null;

  const pidx = shopData.products.findIndex((p) => p.id === product.id);
  if (pidx !== -1) {
    shopData.products[pidx] = product;
  } else {
    shopData.products.push(product);
  }

  saveShopData();
  broadcastToAll({ type: 'products_update', data: shopData.products });
  console.log('Product saved:', product.id);
  return product;
}

function deleteProduct(id) {
  const numericId = Number(id);
  const before = shopData.products.length;
  shopData.products = shopData.products.filter((p) => p.id !== numericId);

  if (shopData.products.length === before) return false;

  saveShopData();
  broadcastToAll({ type: 'products_update', data: shopData.products });
  console.log('Product deleted:', numericId);
  return true;
}

function addCustomer(customer) {
  if (!customer || !customer.phone) return null;
  if (!shopData.customers.find((c) => c.phone === customer.phone)) {
    shopData.customers.push(customer);
    saveShopData();
    broadcastToAll({ type: 'customers_update', data: shopData.customers });
  }
  return customer;
}

// ============================
// REST API Endpoints
// ============================

// Simple in-memory brute-force protection for admin-authenticated endpoints
const loginAttempts = new Map();
const MAX_LOGIN_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

function isLockedOut(ip) {
  const attempt = loginAttempts.get(ip);
  return !!(attempt && attempt.count >= MAX_LOGIN_ATTEMPTS && Date.now() < attempt.resetAt);
}

function recordFailedAttempt(ip) {
  const now = Date.now();
  const attempt = loginAttempts.get(ip);
  const next = (attempt && now < attempt.resetAt)
    ? { count: attempt.count + 1, resetAt: attempt.resetAt }
    : { count: 1, resetAt: now + LOGIN_WINDOW_MS };
  loginAttempts.set(ip, next);
}

function clearAttempts(ip) {
  loginAttempts.delete(ip);
}

function isValidAdmin(username, password) {
  return username === ADMIN_USERNAME && password === ADMIN_PASSWORD;
}

app.post('/api/admin/login', (req, res) => {
  const ip = req.ip;

  if (isLockedOut(ip)) {
    return res.status(429).json({ success: false, error: 'Too many attempts. Try again later.' });
  }

  const { username, password } = req.body || {};

  if (isValidAdmin(username, password)) {
    clearAttempts(ip);
    return res.json({ success: true });
  }

  recordFailedAttempt(ip);
  res.status(401).json({ success: false, error: 'Invalid credentials' });
});

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    clients: clients.size,
    orders: shopData.orders.length,
    products: shopData.products.length,
    uptime: process.uptime(),
  });
});

app.get('/api/data', (req, res) => {
  res.json(shopData);
});

app.get('/api/orders', (req, res) => {
  res.json(shopData.orders);
});

app.get('/api/products', (req, res) => {
  res.json(shopData.products);
});

app.post('/api/orders', (req, res) => {
  const order = addOrder(req.body);
  res.json({ success: true, order });
});

app.put('/api/orders/:id', (req, res) => {
  const order = updateOrderStatus(req.params.id, req.body.status);

  if (!order) {
    return res.status(404).json({ success: false, error: 'Order not found' });
  }

  res.json({ success: true, order });
});

app.post('/api/products', (req, res) => {
  const product = upsertProduct(req.body);
  if (!product) {
    return res.status(400).json({ success: false, error: 'Invalid product data' });
  }
  res.json({ success: true, product });
});

app.put('/api/products/:id', (req, res) => {
  const product = { ...req.body, id: parseInt(req.params.id, 10) };
  const saved = upsertProduct(product);

  if (!saved) {
    return res.status(400).json({ success: false, error: 'Invalid product data' });
  }

  res.json({ success: true, product: saved });
});

app.delete('/api/products/:id', (req, res) => {
  const deleted = deleteProduct(req.params.id);

  if (!deleted) {
    return res.status(404).json({ success: false, error: 'Product not found' });
  }

  res.json({ success: true });
});

app.post('/api/customers', (req, res) => {
  const customer = addCustomer(req.body);
  if (!customer) {
    return res.status(400).json({ success: false, error: 'Invalid customer data' });
  }
  res.json({ success: true, customer });
});

// ============================
// Backup / Restore (admin only)
// ============================
// On Render's free tier the filesystem is not persistent, so shop-data.json
// resets on every redeploy or restart. These endpoints let an admin download
// a snapshot and re-upload it later to restore products, orders and customers.

app.post('/api/export', (req, res) => {
  const { username, password } = req.body || {};

  if (isLockedOut(req.ip)) {
    return res.status(429).json({ success: false, error: 'Too many attempts. Try again later.' });
  }

  if (!isValidAdmin(username, password)) {
    recordFailedAttempt(req.ip);
    return res.status(401).json({ success: false, error: 'Invalid credentials' });
  }

  clearAttempts(req.ip);
  const filename = `shopzone-backup-${new Date().toISOString().slice(0, 10)}.json`;
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.json(shopData);
});

app.post('/api/import', (req, res) => {
  const ip = req.ip;

  if (isLockedOut(ip)) {
    return res.status(429).json({ success: false, error: 'Too many attempts. Try again later.' });
  }

  const { username, password, data } = req.body || {};

  if (!isValidAdmin(username, password)) {
    recordFailedAttempt(ip);
    return res.status(401).json({ success: false, error: 'Invalid credentials' });
  }
  clearAttempts(ip);

  if (!data || typeof data !== 'object') {
    return res.status(400).json({ success: false, error: 'Invalid backup file' });
  }

  const { products, orders, customers, suppliers } = data;
  if (!Array.isArray(products) || !Array.isArray(orders)) {
    return res.status(400).json({ success: false, error: 'Backup file is missing products or orders' });
  }

  shopData = {
    products,
    orders,
    customers: Array.isArray(customers) ? customers : [],
    suppliers: Array.isArray(suppliers) ? suppliers : [],
  };

  broadcastFullState();
  console.log(`Data restored from backup: ${products.length} products, ${orders.length} orders`);
  res.json({ success: true, products: products.length, orders: orders.length });
});

function getLocalIpAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];

  Object.values(interfaces).forEach((entries) => {
    entries.forEach((entry) => {
      if (entry.family === 'IPv4' && !entry.internal) {
        addresses.push(entry.address);
      }
    });
  });

  return addresses;
}

// ============================
// Server Start
// ============================
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';

async function start() {
  await ensureSchema();
  shopData = await loadShopData();

  server.listen(PORT, HOST, () => {
    const lanAddresses = getLocalIpAddresses();

    console.log('');
    console.log('🚀 ShopZone Server is running');
    console.log('────────────────────────────────────────');
    console.log(`   Storage: ${usePostgres ? 'Postgres (DATABASE_URL)' : `local file (${DATA_FILE})`}`);
    console.log(`   Local:   http://localhost:${PORT}`);
    lanAddresses.forEach((ip) => {
      console.log(`   Network: http://${ip}:${PORT}`);
    });
    console.log(`   WebSocket: ws://<host>:${PORT}`);
    console.log('────────────────────────────────────────');
    console.log('   Open the Network URL on phones/tablets');
    console.log('   on the same Wi-Fi to sync orders live.');
    console.log('');
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
