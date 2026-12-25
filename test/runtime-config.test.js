'use strict';

const assert = require('assert');
const { parseAllowedOrigins, validateRuntimeConfig } = require('../src/config/runtime');

assert.deepStrictEqual(
  parseAllowedOrigins(' https://one.example/,https://two.example, https://one.example '),
  ['https://one.example', 'https://two.example']
);

const production = validateRuntimeConfig({ HOSTING_ENV: 'render', DATABASE_URL: '', ALLOWED_ORIGINS: '' });
assert.ok(production.errors.some((e) => e.includes('DATABASE_URL')));
assert.ok(production.warnings.some((w) => w.includes('ALLOWED_ORIGINS')));

const local = validateRuntimeConfig({ HOSTING_ENV: '', DATABASE_URL: '', ALLOWED_ORIGINS: '' });
assert.deepStrictEqual(local.errors, []);

console.log('runtime config: ok');
