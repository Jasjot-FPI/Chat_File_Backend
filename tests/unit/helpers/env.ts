/*
 * Runs before any application module. dotenv never overrides variables that are already set, so
 * these values win over .env, and the database host cannot resolve even if a mock is forgotten.
 */
Object.assign(process.env, {
  NODE_ENV: 'test',
  BACKEND_PORT: '4999',
  FRONTEND_URL: 'http://localhost:3000',
  DATABASE_URL: 'postgresql://unit:unit@database.invalid:5432/unit_test',
  JWT_ACCESS_SECRET: 'unit-test-access-secret-0123456789abcdef',
  JWT_REFRESH_SECRET: 'unit-test-refresh-secret-0123456789abcdef',
  FILE_STORAGE_PATH: process.env.JEST_STORAGE_PATH,
  MAX_UPLOAD_MB: '1',
  DEMO_OTP: 'false',
});
