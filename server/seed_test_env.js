// TEST PROJECT ONLY. Run from the server/ folder:
//   node seed_test_env.js <device-fingerprint>
// Creates: an admin users/{uid} doc for FIREBASE_SERVER_EMAIL, an allowed device,
// and an all-day shift window so the UI isn't locked.
require('dotenv').config();
const admin = require('./services/firebase-admin');

const db = admin.firestore();

async function main() {
  const email = process.env.FIREBASE_SERVER_EMAIL;
  const fingerprint = process.argv[2];

  if (process.env.FIREBASE_PROJECT_ID !== 'debts-8bfdc') {
    console.error('Refusing to run: FIREBASE_PROJECT_ID is not your test project (debts-8bfdc).');
    process.exit(1);
  }

  const user = await admin.auth().getUserByEmail(email);
  await db.collection('users').doc(user.uid).set(
    { name: 'Nancy', email, role: 'admin', disabled: false, createdAt: new Date() },
    { merge: true }
  );
  console.log(`✅ users/${user.uid} set as admin (${email})`);

  await db.collection('config').doc('shift_times').set({
    timeInHour: 0, timeInMinute: 0, timeoutHour: 23, timeoutMinute: 59, lastResetDate: ''
  }, { merge: true });
  console.log('✅ shift_times set to 00:00–23:59');

  if (fingerprint) {
    await db.collection('config').doc('allowed_devices').set(
      { fingerprints: admin.firestore.FieldValue.arrayUnion(fingerprint) },
      { merge: true }
    );
    console.log('✅ device fingerprint allowed');
  } else {
    console.log('ℹ️ No fingerprint given. Run again with it once you have seen it in the browser console.');
  }
  process.exit(0);
}

main().catch(e => { console.error('❌', e.message); process.exit(1); });