'use strict';

function parseAllowedOrigins(raw) {
  return [...new Set(String(raw || '')
    .split(',')
    .map((value) => value.trim().replace(/\/$/, ''))
    .filter(Boolean))];
}

function safeIdentityPart(value, fallback) {
  const clean = String(value || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 64);
  return clean || fallback;
}

/** Public, non-secret identity for one company deployment. */
function deploymentIdentity(env = process.env) {
  return {
    id: safeIdentityPart(env.COMPANY_ID, 'aculyze-local'),
    name: String(env.COMPANY_NAME || 'Aculyze').trim().slice(0, 120) || 'Aculyze',
    appUrl: String(env.PUBLIC_APP_URL || '').trim().replace(/\/+$/, ''),
  };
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
  if (hostingEnv === 'render' && !String(env.COMPANY_ID || '').trim()) {
    errors.push('COMPANY_ID is required when HOSTING_ENV=render.');
  }
  if (hostingEnv === 'render' && !String(env.COMPANY_NAME || '').trim()) {
    errors.push('COMPANY_NAME is required when HOSTING_ENV=render.');
  }
  if (hostingEnv === 'render' && !String(env.PUBLIC_APP_URL || '').trim()) {
    errors.push('PUBLIC_APP_URL is required when HOSTING_ENV=render.');
  } else if (hostingEnv === 'render' && !/^https:\/\/[^\s/]+(?:\/.*)?$/i.test(String(env.PUBLIC_APP_URL || '').trim())) {
    errors.push('PUBLIC_APP_URL must be an https URL when HOSTING_ENV=render.');
  }
  return { errors, warnings, allowedOrigins: parseAllowedOrigins(env.ALLOWED_ORIGINS), identity: deploymentIdentity(env) };
}

module.exports = { parseAllowedOrigins, deploymentIdentity, validateRuntimeConfig };
