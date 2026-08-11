const pool = require('../config/db');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');

const login = async (req, res) => {
  const { username, password } = req.body;

  try {
    // 🔥 FIX: Lightweight check instead of pulling the whole table into memory
    const userCheck = await pool.query('SELECT 1 FROM users LIMIT 1');
    
    if (userCheck.rows.length === 0) {
      const hashedPassword = await bcrypt.hash('admin123', 10);
      await pool.query(
        'INSERT INTO users (username, password, user_role, shop_code) VALUES ($1, $2, $3, $4)',
        ['admin', hashedPassword, 'Admin', 'HQ_001']
      );
      console.log("Default admin account created: admin / admin123 / Admin / HQ_001");
    }

    const result = await pool.query('SELECT * FROM users WHERE username = $1', [username]);
    
    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid username or password' });
    }

    const user = result.rows[0];
    const isMatch = await bcrypt.compare(password, user.password);
    
    if (!isMatch) {
      return res.status(401).json({ error: 'Invalid username or password' });
    }

    // 🔥 FIX: Ensure JWT_SECRET exists to prevent token forging
    if (!process.env.JWT_SECRET) {
      console.error("FATAL ERROR: JWT_SECRET is not defined in environment variables.");
      return res.status(500).json({ error: 'Internal server configuration error' });
    }

    const token = jwt.sign(
      { 
        id: user.id, 
        username: user.username, 
        role: user.user_role,
        shopCode: user.shop_code 
      }, 
      process.env.JWT_SECRET, 
      { expiresIn: '7d' }
    );

    res.status(200).json({
      message: 'Login successful',
      token,
      user: { 
        id: user.id, 
        username: user.username, 
        role: user.user_role, 
        shopCode: user.shop_code 
      }
    });

  } catch (error) {
    console.error("Login Error:", error);
    res.status(500).json({ error: 'Server error during login' });
  }
};

const register = async (req, res) => {
  const { firstName, lastName, username, email, mobile, password } = req.body;
  const client = await pool.connect();
  
  try {
    await client.query('BEGIN');
    
    const userCheck = await client.query(
      'SELECT id FROM users WHERE username = $1 OR email = $2',
      [username, email]
    );
    
    if (userCheck.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Username or email already taken' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    
    // 🔥 FIX: Changed 'admin' to 'owner' so public registrations don't get god-mode
    await client.query(
      `INSERT INTO users 
          (first_name, last_name, username, email, mobile, password, user_role) 
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [firstName, lastName, username, email, mobile, hashedPassword, 'owner']
    );
    
    await client.query('COMMIT');
    
    res.status(201).json({
      message: 'Account created successfully! You can now log in and create a store.',
    });
    
  } catch (error) {
    await client.query('ROLLBACK'); 
    console.error("registration error", error);
    res.status(500).json({ error: 'server error during registration' });
  } finally {
    client.release();
  }
};

module.exports = { login, register };