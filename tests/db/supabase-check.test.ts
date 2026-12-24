import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateSupabaseReadiness,
  hasDatabasePasswordPlaceholder,
  quotePublicTableIdent,
} from '../../src/server/lib/supabaseCheck.ts';

test('hasDatabasePasswordPlaceholder detects unedited placeholder tokens', () => {
  assert.equal(
    hasDatabasePasswordPlaceholder(
      'postgresql://postgres.ref:[YOUR-DATABASE-PASSWORD]@aws-1-eu-west-1.pooler.supabase.com:5432/postgres'
    ),
    true
  );
  assert.equal(
    hasDatabasePasswordPlaceholder(
      'postgresql://postgres.ref:realSecretPass@aws-1-eu-west-1.pooler.supabase.com:5432/postgres'
    ),
    false
  );
  assert.equal(hasDatabasePasswordPlaceholder(''), false);
});

test('evaluateSupabaseReadiness classifies fields without leaking values', () => {
  const res = evaluateSupabaseReadiness({
    supabaseUrl: 'https://example.supabase.co',
    supabasePublishableKey: 'sb_publishable_demo',
    supabaseJwksUrl: 'https://example.supabase.co/auth/v1/.well-known/jwks.json',
    supabaseSecretKey: '',
    databaseUrl: 'postgresql://postgres:[YOUR-DATABASE-PASSWORD]@host:5432/postgres',
    supabaseStorageBucket: 'pms-attachments',
  });

  assert.deepEqual(res, {
    supabaseUrl: 'ready',
    publishableKey: 'ready',
    jwksUrl: 'ready',
    secretKey: 'missing',
    databaseUrl: 'placeholder',
    storageBucket: 'ready',
    publicCatalogBucket: 'missing',
  });
});

test('quotePublicTableIdent rejects unsafe SQL identifiers', () => {
  assert.equal(quotePublicTableIdent('customers'), '"public"."customers"');
  assert.throws(() => quotePublicTableIdent('users; DROP TABLE users;--'));
});
