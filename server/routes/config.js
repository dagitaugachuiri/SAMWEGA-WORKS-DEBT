const express = require('express');
const router = express.Router();
const admin = require('../services/firebase-admin');
const { authenticate } = require('../middleware/auth');

const db = admin.firestore();

// Get fingerprints
router.get('/fingerprints', async (req, res) => {
  try {
    const doc = await db.collection('config').doc('allowed_devices').get();
    if (!doc.exists) {
      return res.status(200).json({ success: true, data: [] });
    }
    res.status(200).json({ success: true, data: doc.data().fingerprints || [] });
  } catch (error) {
    console.error('Error fetching fingerprints:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Get shift times
router.get('/shift-times', async (req, res) => {
  try {
    const doc = await db.collection('config').doc('shift_times').get();
    if (!doc.exists) {
      return res.status(200).json({ 
        success: true, 
        data: {
          timeoutHour: 12,
          timeoutMinute: 40,
          timeInHour: 8,
          timeInMinute: 0,
          lastResetDate: ''
        } 
      });
    }
    res.status(200).json({ success: true, data: doc.data() });
  } catch (error) {
    console.error('Error fetching shift times:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Get authorized vehicles
router.get('/vehicles', authenticate, async (req, res) => {
  try {
    const snapshot = await db.collection('vehicles').get();
    const vehicles = snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }));
    res.status(200).json({ success: true, data: vehicles });
  } catch (error) {
    console.error('Error fetching vehicles:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Get sales reps
router.get('/salesReps', authenticate, async (req, res) => {
  try {
    const snapshot = await db.collection('salesReps').get();
    const reps = snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }));
    res.status(200).json({ success: true, data: reps });
  } catch (error) {
    console.error('Error fetching sales reps:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Add vehicle
router.post('/vehicles', authenticate, async (req, res) => {
  try {
    const { plateNumber } = req.body;
    if (!plateNumber) return res.status(400).json({ success: false, error: 'Plate number required' });
    const docRef = await db.collection('vehicles').add({ plateNumber });
    res.status(201).json({ success: true, data: { id: docRef.id, plateNumber } });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Delete vehicle
router.delete('/vehicles/:id', authenticate, async (req, res) => {
  try {
    await db.collection('vehicles').doc(req.params.id).delete();
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Add sales rep
router.post('/salesReps', authenticate, async (req, res) => {
  try {
    const { name } = req.body;
    if (!name) return res.status(400).json({ success: false, error: 'Name required' });
    const docRef = await db.collection('salesReps').add({ name });
    res.status(201).json({ success: true, data: { id: docRef.id, name } });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Delete sales rep
router.delete('/salesReps/:id', authenticate, async (req, res) => {
  try {
    await db.collection('salesReps').doc(req.params.id).delete();
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ---------------------------------------------------------------------------
// Banks / wallets (admin-managed payment destinations)
// ---------------------------------------------------------------------------
const DEFAULT_BANKS = ['Equity', 'Old KCB', 'New KCB', 'Old Absa', 'New Absa', 'Family'];

const bankId = (name) =>
  name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

const isAdminUser = (user) => !!user && user.viaToken === true && (user.admin === true || user.role === 'admin');

// Get banks (seeds the original six once, so existing behaviour is unchanged)
router.get('/banks', authenticate, async (req, res) => {
  try {
    const banksRef = db.collection('banks');
    let snapshot = await banksRef.get();

    if (snapshot.empty) {
      const metaRef = db.collection('config').doc('banks_meta');
      const meta = await metaRef.get();
      if (!meta.exists) {
        const batch = db.batch();
        DEFAULT_BANKS.forEach((name, index) => {
          batch.set(banksRef.doc(bankId(name)), { name, order: index, createdAt: new Date() });
        });
        batch.set(metaRef, { seeded: true, seededAt: new Date() });
        await batch.commit();
        snapshot = await banksRef.get();
      }
    }

    const banks = snapshot.docs
      .map(doc => ({ id: doc.id, ...doc.data() }))
      .sort((a, b) => (a.order ?? 1e15) - (b.order ?? 1e15) || String(a.name).localeCompare(String(b.name)));

    res.status(200).json({ success: true, data: banks });
  } catch (error) {
    console.error('Error fetching banks:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Add bank (admin only)
router.post('/banks', authenticate, async (req, res) => {
  try {
    if (!isAdminUser(req.user)) {
      return res.status(403).json({ success: false, error: 'Only admins can add banks' });
    }
    const name = typeof req.body.name === 'string' ? req.body.name.trim().replace(/\s+/g, ' ') : '';
    if (name.length < 2 || name.length > 40) {
      return res.status(400).json({ success: false, error: 'Bank name must be 2 to 40 characters' });
    }
    const id = bankId(name);
    if (!id) {
      return res.status(400).json({ success: false, error: 'Bank name must contain letters or numbers' });
    }
    const docRef = db.collection('banks').doc(id);
    if ((await docRef.get()).exists) {
      return res.status(409).json({ success: false, error: 'That bank already exists' });
    }
    const bank = { name, order: Date.now(), createdAt: new Date(), createdBy: req.user.uid || null };
    await docRef.set(bank);
    res.status(201).json({ success: true, data: { id, ...bank } });
  } catch (error) {
    console.error('Error adding bank:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Delete bank (admin only). Past payments keep the bank name they were saved with.
router.delete('/banks/:id', authenticate, async (req, res) => {
  try {
    if (!isAdminUser(req.user)) {
      return res.status(403).json({ success: false, error: 'Only admins can delete banks' });
    }
    await db.collection('banks').doc(req.params.id).delete();
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting bank:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

module.exports = router;
