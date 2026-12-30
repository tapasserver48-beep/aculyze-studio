'use strict';

const assert = require('assert');
const { deploymentIdentity, parseAllowedOrigins, validateRuntimeConfig } = require('../src/config/runtime');

assert.deepStrictEqual(
  parseAllowedOrigins(' https://one.example/,https://two.example, https://one.example '),
  ['https://one.example', 'https://two.example']
);
assert.deepStrictEqual(deploymentIdentity({ COMPANY_ID: ' Acme South / 01 ', COMPANY_NAME: 'Acme South', PUBLIC_APP_URL: 'https://acme.example/' }), {
  id: 'acme-south-01', name: 'Acme South', appUrl: 'https://acme.example',
});

const production = validateRuntimeConfig({ HOSTING_ENV: 'render', DATABASE_URL: '', ALLOWED_ORIGINS: '' });
assert.ok(production.errors.some((e) => e.includes('DATABASE_URL')));
assert.ok(production.warnings.some((w) => w.includes('ALLOWED_ORIGINS')));
assert.ok(production.warnings.some((w) => w.includes('COMPANY_ID')));
assert.strictEqual(production.identity.id, 'aculyze-local');

const local = validateRuntimeConfig({ HOSTING_ENV: '', DATABASE_URL: '', ALLOWED_ORIGINS: '' });
assert.deepStrictEqual(local.errors, []);

console.log('runtime config: ok');
