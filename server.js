const app = require('./app.js');

const PORT = process.env.PORT || 5000;

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Node Server running on port ${PORT}`);
});