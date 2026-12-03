/**
 * Secure Owner Provisioning Script (Backend-only, uses Supabase Auth Admin API)
 *
 * Usage:
 *   1. Add SUPABASE_SERVICE_ROLE_KEY=<your_service_role_key> to your local .env (gitignored).
 *   2. Run: node scripts/create-owner.js
 *
 * Security guarantees:
 *   - Checks for existing owner@dorecoffee.com before creating (no duplicates).
 *   - Uses official supabase.auth.admin.createUser() with email_confirm: true and app_metadata.role = 'owner'.
 *   - NEVER touches admin@dorecoffee.com or any other existing account.
 *   - NEVER echoes or prints any password or SUPABASE_SERVICE_ROLE_KEY to stdout/stderr/logs.
 */
require('dotenv').config();
const readline = require('readline');
const ws = require('ws');
const { createClient } = require('@supabase/supabase-js');

const OWNER_EMAIL = 'owner@dorecoffee.com';
const OWNER_NAME = 'Owner DORE';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

function promptHidden(promptText) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });
    const onData = (char) => {
      const s = char + '';
      if (s === '\n' || s === '\r' || s === '\u0004') {
        process.stdin.removeListener('data', onData);
      } else {
        readline.clearLine(process.stdout, 0);
        readline.cursorTo(process.stdout, 0);
        process.stdout.write(promptText + '*'.repeat(rl.line.length));
      }
    };
    process.stdin.on('data', onData);
    rl.question(promptText, (answer) => {
      process.stdin.removeListener('data', onData);
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

async function findUserByEmail(adminClient, targetEmail) {
  let page = 1;
  while (page <= 20) {
    const { data, error } = await adminClient.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    const users = data?.users || [];
    const found = users.find((u) => String(u.email || '').toLowerCase() === targetEmail.toLowerCase());
    if (found) return found;
    if (users.length < 200) break;
    page += 1;
  }
  return null;
}

(async () => {
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    console.error('ERROR: SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY wajib tersedia di file .env lokal (gitignored).');
    console.error('Ambil Service Role Key dari Supabase Dashboard -> Project Settings -> API, lalu simpan di .env.');
    process.exit(1);
  }

  const adminClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    realtime: { transport: ws },
  });

  console.log(`Memeriksa apakah ${OWNER_EMAIL} sudah terdaftar di Supabase Auth...`);
  const existing = await findUserByEmail(adminClient, OWNER_EMAIL);

  if (existing) {
    console.log('\nAkun sudah terdaftar (tidak membuat duplikat):');
    console.log('  User ID       :', existing.id);
    console.log('  Email         :', existing.email);
    console.log('  Email Verified:', Boolean(existing.email_confirmed_at));
    console.log('  Role          :', existing.app_metadata?.role || '(belum diset)');
    console.log('  Aktif         :', existing.app_metadata?.is_active !== false);

    if (existing.app_metadata?.role !== 'owner' || existing.app_metadata?.is_active === false) {
      const { data: updated, error: updErr } = await adminClient.auth.admin.updateUserById(existing.id, {
        app_metadata: { ...(existing.app_metadata || {}), role: 'owner', is_active: true },
        email_confirm: true,
        ban_duration: 'none',
      });
      if (updErr) throw updErr;
      console.log('  Status Update : app_metadata.role="owner" & is_active=true berhasil ditetapkan.');
      console.log('  Verified Role :', updated.user?.app_metadata?.role);
    }

    if (process.argv.includes('--set-password')) {
      const password = await promptHidden(`\nMasukkan password baru untuk ${OWNER_EMAIL} (min. 8 karakter): `);
      if (!password || password.length < 8) {
        console.error('ERROR: Password minimal 8 karakter.');
        process.exit(1);
      }
      const confirm = await promptHidden('Konfirmasi password: ');
      if (password !== confirm) {
        console.error('ERROR: Konfirmasi password tidak cocok.');
        process.exit(1);
      }
      const { error: pwErr } = await adminClient.auth.admin.updateUserById(existing.id, { password });
      if (pwErr) throw pwErr;
      console.log('  Password      : Berhasil diperbarui (disembunyikan — tidak dicetak ke log/terminal).');
    }
    return;
  }

  const password = await promptHidden(`Masukkan password baru untuk ${OWNER_EMAIL} (min. 8 karakter): `);
  if (!password || password.length < 8) {
    console.error('ERROR: Password minimal 8 karakter.');
    process.exit(1);
  }
  const confirm = await promptHidden('Konfirmasi password: ');
  if (password !== confirm) {
    console.error('ERROR: Konfirmasi password tidak cocok.');
    process.exit(1);
  }

  const { data, error } = await adminClient.auth.admin.createUser({
    email: OWNER_EMAIL,
    password,
    email_confirm: true,
    app_metadata: {
      role: 'owner',
      is_active: true,
    },
    user_metadata: {
      name: OWNER_NAME,
    },
  });

  if (error) throw error;

  console.log('\nAkun Owner permanen berhasil dibuat via Supabase Auth Admin API:');
  console.log('  User ID       :', data.user.id);
  console.log('  Email         :', data.user.email);
  console.log('  Email Verified:', Boolean(data.user.email_confirmed_at));
  console.log('  app_metadata  :', JSON.stringify(data.user.app_metadata));
  console.log('  Password      : (disembunyikan — tidak pernah dicetak ke log/terminal)');
})().catch((err) => {
  console.error('Gagal memproses akun Owner:', err.message || err);
  process.exit(1);
});
