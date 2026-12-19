require('dotenv').config();

function list(value) {
  return (value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

const config = {
  port: Number(process.env.PORT) || 3000,
  corsOrigins: list(process.env.CORS_ORIGINS),
  supabaseUrl: process.env.SUPABASE_URL || '',
  supabaseSecretKey: process.env.SUPABASE_SECRET_KEY || '',
  supabaseJwtSecret: process.env.SUPABASE_JWT_SECRET || '',
  databaseUrl: process.env.DATABASE_URL || '',
};

module.exports = config;
