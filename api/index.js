// Vercel entry point: every /api request runs in this one Express Function (PA3 Figure 3.4).
const { createApp } = require('../backend/src/app');

module.exports = createApp();
