const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const dotenv = require('dotenv');
const jwt = require('jsonwebtoken');

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

// =====================
// PostgreSQL Pool
// =====================
const pool = new Pool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  port: 5432,
  max: 10,
});

// =====================
// JWT Middleware
// =====================
const verifyToken = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token provided' });

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.userId = decoded.id;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
};

// =====================
// AUTH
// =====================
app.post('/api/auth/google', async (req, res) => {
  const client = await pool.connect();
  try {
    const { idToken } = req.body;

    const { rows } = await client.query(
      'SELECT * FROM users WHERE email = $1',
      [`user_${idToken}@gunplazone.com`]
    );

    let user = rows[0];

    if (!user) {
      const insert = await client.query(
        `INSERT INTO users (email, role)
         VALUES ($1, 'user')
         RETURNING id, email, role`,
        [`user_${idToken}@gunplazone.com`]
      );
      user = insert.rows[0];
    }

    const token = jwt.sign(
      { id: user.id, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );

    res.json({ token, user });
  } catch (err) {
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// =====================
// PRODUCTS
// =====================
app.get('/api/products', async (req, res) => {
  const { category } = req.query;
  try {
    const query = category && category !== 'All'
      ? 'SELECT * FROM products WHERE category = $1'
      : 'SELECT * FROM products';

    const params = category && category !== 'All' ? [category] : [];
    const { rows } = await pool.query(query, params);

    res.json({ data: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/products/:id', async (req, res) => {
  const { rows } = await pool.query(
    'SELECT * FROM products WHERE id = $1',
    [req.params.id]
  );

  if (!rows.length) {
    return res.status(404).json({ error: 'Product not found' });
  }

  res.json({ data: rows[0] });
});

app.post('/api/products', async (req, res) => {
  const { name, description, category, price, image_url, stock } = req.body;

  const { rows } = await pool.query(
    `INSERT INTO products
     (name, description, category, price, image_url, stock)
     VALUES ($1,$2,$3,$4,$5,$6)
     RETURNING *`,
    [name, description, category, price, image_url, stock]
  );

  res.json({ data: rows[0] });
});

// =====================
// ORDERS (TRANSACTION)
// =====================
app.post('/api/orders', async (req, res) => {
  const client = await pool.connect();
  try {
    const { userId, items, totalAmount, shippingAddress, deliveryOption, paymentMethod } = req.body;

    if (!userId) {
      return res.status(400).json({ message: 'userId is required' });
    }

    await client.query('BEGIN');

    const orderRes = await client.query(
      `INSERT INTO orders
       (user_id, total_amount, shipping_address, delivery_option, payment_method)
       VALUES ($1,$2,$3,$4,$5)
       RETURNING id`,
      [userId, totalAmount, shippingAddress, deliveryOption, paymentMethod]
    );
    // console.log(orderRes, 'order res')

    if (!orderRes.rows.length) {
      throw new Error('Order insert failed');
    }

    const orderId = orderRes?.rows[0]?.id;

    for (const item of items) {
      console.log(item, 'each item')
      await client.query(
        `INSERT INTO order_items
         (order_id, product_id, quantity, price)
         VALUES ($1,$2,$3,$4)`,
        [orderId, item.productId, item.qty, item.price]
      );
    }

    await client.query('COMMIT');
    res.status(201).json({ data: { id: orderId } });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// GET MY ORDERS
app.get('/api/orders', async (req, res) => {
  try {
    const result = await pool.query(
      `
      SELECT
        id,
        total_amount,
        status,
        created_at
      FROM orders
      ORDER BY created_at DESC
      `
    );

    res.json({
      data: result.rows.map(order => ({
        id: order.id,
        status: order.status || 'Pending',
        totalAmount: Number(order.total_amount),
        createdAt: order.created_at,
      })),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});



// GET My Order by ID
app.get('/api/orders/:id', async (req, res) => {
  try {
    const orderId = req.params.id.replace('#ORD-', '');
    const connection = await pool.getConnection();

    const [orders] = await connection.query(
      'SELECT * FROM orders WHERE id = ? AND userId = ?',
      [orderId, req.userId]
    );

    if (orders.length === 0) {
      connection.release();
      return res.status(404).json({ error: 'Order not found' });
    }

    const [items] = await connection.query(
      `
      SELECT 
        oi.quantity,
        oi.price,
        p.name,
        p.image_url
      FROM order_items oi
      JOIN products p ON p.id = oi.productId
      WHERE oi.orderId = ?
      `,
      [orderId]
    );

    connection.release();

    res.json({
      data: {
        ...orders[0],
        items,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// =====================
// CHAT
// =====================
app.get('/api/chat/messages', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT * FROM chat_messages
     WHERE user_id = $1
     ORDER BY timestamp ASC`,
    [req.userId]
  );

  res.json({ data: rows });
});

app.post('/api/chat/messages', async (req, res) => {
  const { message } = req.body;

  const { rows } = await pool.query(
    `INSERT INTO chat_messages
     (user_id, message, is_user_message)
     VALUES ($1,$2,true)
     RETURNING *`,
    [req.userId, message]
  );

  res.json({ data: rows[0] });
});

// =====================
// FAVORITES
// =====================
app.post('/api/favorites', async (req, res) => {
  const { productId } = req.body;

  const { rows } = await pool.query(
    `INSERT INTO favorites (user_id, product_id)
     VALUES ($1,$2)
     RETURNING id`,
    [req.userId, productId]
  );

  res.json({ data: rows[0] });
});

// =====================
// HEALTH
// =====================
app.get('/api/health', (_, res) => res.json({ status: 'OK' }));

app.listen(process.env.PORT || 3000, () =>
  console.log('Server running 🚀')
);
