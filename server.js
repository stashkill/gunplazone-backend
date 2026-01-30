const express = require('express');
const mysql = require('mysql2/promise');
const cors = require('cors');
const dotenv = require('dotenv');
const jwt = require('jsonwebtoken');

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

// Database Connection Pool
const pool = mysql.createPool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
});

// Middleware untuk verifikasi JWT
const verifyToken = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token provided' });

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.userId = decoded.id;
    next();
  } catch (err) {
    res.status(401).json({ error: 'Invalid token' });
  }
};

// ============ AUTH ROUTES ============

app.post('/api/auth/google', async (req, res) => {
  try {
    const { idToken } = req.body;
    // Verify token dengan Google (simplified)
    
    const connection = await pool.getConnection();
    
    // Find or create user
    const [users] = await connection.query(
      'SELECT * FROM users WHERE openId = ?',
      [idToken]
    );

    let user;
    if (users.length === 0) {
      // Create new user
      const result = await connection.query(
        'INSERT INTO users (openId, email, loginMethod) VALUES (?, ?, ?)',
        [idToken, `user_${Date.now()}@gunplazone.com`, 'google']
      );
      user = { id: result[0].insertId, openId: idToken, role: 'user' };
    } else {
      user = users[0];
    }

    const token = jwt.sign(
      { id: user.id, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );

    connection.release();
    res.json({ token, user });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/logout', (req, res) => {
  res.json({ message: 'Logged out' });
});

// ============ PRODUCT ROUTES ============

app.get('/api/products', async (req, res) => {
  try {
    const { category } = req.query;
    const connection = await pool.getConnection();

    let query = 'SELECT * FROM products';
    const params = [];

    if (category && category !== 'All') {
      query += ' WHERE category = ?';
      params.push(category);
    }

    const [products] = await connection.query(query, params);
    connection.release();

    res.json({ data: products });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/products/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const connection = await pool.getConnection();

    const [products] = await connection.query(
      'SELECT * FROM products WHERE id = ?',
      [id]
    );
    connection.release();

    if (products.length === 0) {
      return res.status(404).json({ error: 'Product not found' });
    }

    res.json({ data: products[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/products', async (req, res) => {
  try {
    const { name, description, category, price, image_url, stock } = req.body;
    const connection = await pool.getConnection();

    const result = await connection.query(
      'INSERT INTO products (name, description, category, price, image_url, stock) VALUES (?, ?, ?, ?, ?, ?)',
      [name, description, category, price, image_url, stock]
    );

    connection.release();
    res.json({ data: { id: result[0].insertId, ...req.body } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/products/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { name, description, category, price, image_url, stock } = req.body;
    const connection = await pool.getConnection();

    await connection.query(
      'UPDATE products SET name=?, description=?, category=?, price=?, image_url=?, stock=? WHERE id=?',
      [name, description, category, price, image_url, stock, id]
    );

    connection.release();
    res.json({ data: { id, ...req.body } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/products/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const connection = await pool.getConnection();

    await connection.query('DELETE FROM products WHERE id = ?', [id]);
    connection.release();

    res.json({ message: 'Product deleted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============ ORDER ROUTES ============

app.post('/api/orders', async (req, res) => {
  try {
    const { items, totalAmount, shippingAddress, deliveryOption, paymentMethod } = req.body;
    const connection = await pool.getConnection();

    const result = await connection.query(
      'INSERT INTO orders (userId, totalAmount, shippingAddress, deliveryOption, paymentMethod) VALUES (?, ?, ?, ?, ?)',
      [req.userId, totalAmount, shippingAddress, deliveryOption, paymentMethod]
    );

    const orderId = result[0].insertId;

    // Insert order items
    for (const item of items) {
      await connection.query(
        'INSERT INTO order_items (orderId, productId, quantity, price) VALUES (?, ?, ?, ?)',
        [orderId, item.product.id, item.quantity, item.product.price]
      );
    }

    connection.release();
    res.json({ data: { id: orderId, ...req.body } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/orders', async (req, res) => {
  try {
    const connection = await pool.getConnection();

    const [orders] = await connection.query(
      'SELECT * FROM orders WHERE userId = ? ORDER BY createdAt DESC',
      [req.userId]
    );

    connection.release();
    res.json({ data: orders });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============ CHAT ROUTES ============

app.get('/api/chat/messages', async (req, res) => {
  try {
    const connection = await pool.getConnection();

    const [messages] = await connection.query(
      'SELECT * FROM chat_messages WHERE userId = ? ORDER BY timestamp ASC',
      [req.userId]
    );

    connection.release();
    res.json({ data: messages });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/chat/messages', async (req, res) => {
  try {
    const { message } = req.body;
    const connection = await pool.getConnection();

    const result = await connection.query(
      'INSERT INTO chat_messages (userId, message, isUserMessage) VALUES (?, ?, ?)',
      [req.userId, message, true]
    );

    connection.release();
    res.json({ data: { id: result[0].insertId, message, isUserMessage: true } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============ FAVORITES ROUTES ============

app.get('/api/favorites', async (req, res) => {
  try {
    const connection = await pool.getConnection();

    const [favorites] = await connection.query(
      `SELECT f.*, p.* FROM favorites f 
       JOIN products p ON f.productId = p.id 
       WHERE f.userId = ?`,
      [req.userId]
    );

    connection.release();
    res.json({ data: favorites });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/favorites', async (req, res) => {
  try {
    const { productId } = req.body;
    const connection = await pool.getConnection();

    const result = await connection.query(
      'INSERT INTO favorites (userId, productId) VALUES (?, ?)',
      [req.userId, productId]
    );

    connection.release();
    res.json({ data: { id: result[0].insertId, productId } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/favorites/:productId', async (req, res) => {
  try {
    const { productId } = req.params;
    const connection = await pool.getConnection();

    await connection.query(
      'DELETE FROM favorites WHERE userId = ? AND productId = ?',
      [req.userId, productId]
    );

    connection.release();
    res.json({ message: 'Removed from favorites' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============ HEALTH CHECK ============

app.get('/api/health', (req, res) => {
  res.json({ status: 'OK' });
});

// Start Server
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});