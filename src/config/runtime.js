'use strict';

function parseAllowedOrigins(raw) {
  return [...new Set(String(raw || '')
    .split(',')
    .map((value) => value.trim().replace(/\/$/, ''))
    .filter(Boolean))];
}

function validateRuntimeConfig(env = process.env) {
  const hostingEnv = String(env.HOSTING_ENV || '').trim().toLowerCase();
  const errors = [];
  const warnings = [];
  if (hostingEnv === 'render' && !String(env.DATABASE_URL || '').trim()) {
    errors.push('DATABASE_URL is required when HOSTING_ENV=render.');
  }
  if (hostingEnv === 'render' && !parseAllowedOrigins(env.ALLOWED_ORIGINS).length) {
    warnings.push('ALLOWED_ORIGINS is not set; cross-origin browser access is disabled.');
  }
  return { errors, warnings, allowedOrigins: parseAllowedOrigins(env.ALLOWED_ORIGINS) };
}

module.exports = { parseAllowedOrigins, validateRuntimeConfig };
