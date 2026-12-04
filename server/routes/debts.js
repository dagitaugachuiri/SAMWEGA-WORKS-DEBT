const express = require('express');
const { collection, addDoc, getDocs, query, where, or, orderBy, limit, startAfter, doc, getDoc, updateDoc, setDoc, getFirestore, arrayUnion, getCountFromServer } = require('firebase/firestore');
const { getFirestoreApp } = require('../services/firebase');
const { authenticate } = require('../middleware/auth');
const { validate, schemas } = require('../middleware/validation');
const smsService = require('../services/sms');
const defaulting = require('../services/defaulting');

const axios = require('axios');
const router = express.Router();

// Generate unique debt code
const generateDebtCode = async () => {
  const db = getFirestoreApp();
  let code;
  let isUnique = false;
  const maxAttempts = 10;
  let attempts = 0;

  while (!isUnique && attempts < maxAttempts) {
    code = Math.floor(100000 + Math.random() * 900000).toString();
    const q = query(collection(db, 'debts'), where('debtCode', '==', code), limit(1));
    const querySnapshot = await getDocs(q);
    isUnique = querySnapshot.empty;
    attempts++;
  }

  if (!isUnique) {
    throw new Error('Failed to generate unique debt code');
  }

  return code;
};

// POST /debts - Create debt and update/create customer records
router.post('/', authenticate, validate(schemas.debt), async (req, res) => {
  try {
    console.log('POST /debts request body:', JSON.stringify(req.body, null, 2));
    const db = getFirestore();
    const userId = req.user.uid;

    // Normalize phone number if storeOwner is provided
    let normalizedPhoneNumber;
    if (req.body.storeOwner && req.body.storeOwner.phoneNumber) {
      normalizedPhoneNumber = req.body.storeOwner.phoneNumber.replace(/\s/g, '');
    }

    // Generate unique debt code
    const debtCode = await generateDebtCode();

    // Create debt record, preserving original flexibility with req.body
    const debtData = {
      ...req.body,
      salesRep: (req.body.salesRep || '').trim(),
      userId,
      debtCode,
      status: 'pending',
      paidAmount: 0,
      remainingAmount: Number(req.body.amount),
      createdAt: new Date(),
      lastUpdatedAt: new Date(),
      manualPaymentRequested: false,
      ...(req.body.storeOwner && normalizedPhoneNumber
        ? { storeOwner: { ...req.body.storeOwner, phoneNumber: normalizedPhoneNumber } }
        : {}),
    };
    console.log('Debt data to save:', JSON.stringify(debtData, null, 2));

    const debtRef = await addDoc(collection(db, 'debts'), debtData);
    const debtId = debtRef.id;
    console.log('Debt created with ID:', debtId);

    // Create or update customer record if storeOwner and store are provided
    let customerData = null;
    if (req.body.storeOwner && normalizedPhoneNumber && req.body.store) {
      const { name } = req.body.storeOwner;
      const { name: shopName, location } = req.body.store;
      const customerRef = doc(db, 'customers', normalizedPhoneNumber);
      const customerSnap = await getDoc(customerRef);

      if (customerSnap.exists()) {
        // Update existing customer: only append debtCode and update lastUpdatedAt
        await updateDoc(customerRef, {
          debtIds: arrayUnion(debtCode),
          lastUpdatedAt: new Date(),
        });
        console.log('Customer debtIds updated for ID:', normalizedPhoneNumber);
        // Fetch updated customer data for response
        const updatedCustomerSnap = await getDoc(customerRef);
        customerData = {
          phoneNumber: normalizedPhoneNumber,
          ...updatedCustomerSnap.data(),
        };
      } else {
        // Create new customer 
        customerData = {
          phoneNumber: normalizedPhoneNumber,
          name,
          shopName,
          location,
          debtIds: [debtCode],
          createdBy: userId,
          createdAt: new Date(),
          lastUpdatedAt: new Date(),
        };
        // Remove undefined fields to prevent Firebase error
        Object.keys(customerData).forEach(key => customerData[key] === undefined && delete customerData[key]);
        console.log('Customer data to save:', JSON.stringify(customerData, null, 2));
        await setDoc(customerRef, customerData);
        console.log('Customer record created with ID:', normalizedPhoneNumber);
      }
    }

    // Send SMS notification if storeOwner phoneNumber is available
    let smsResult = { data: null };
    if (normalizedPhoneNumber) {
      const smsMessage = smsService.generateInvoiceSMS(debtData, normalizedPhoneNumber);
      console.log('SMS message:', smsMessage);
      smsResult = await smsService.sendSMS(
        normalizedPhoneNumber,
        smsMessage,
        userId,
        debtId
      );
      console.log('SMS result:', JSON.stringify(smsResult, null, 2));
    }

    res.status(201).json({
      success: true,
      data: { id: debtId, ...debtData },
      ...(customerData ? { customer: { id: normalizedPhoneNumber, ...customerData } } : {}),
      sms: smsResult.data,
    });
  } catch (error) {
    console.error('Create debt/customer error:', error.message, error.stack);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to create debt or customer record',
    });
  }
});
// Get all debts for authenticated user
router.get('/', authenticate, async (req, res) => {
  try {
    const db = getFirestoreApp();
    const userId = req.user.uid;

    // Query parameters for filtering and pagination
    const { status, limit: limitParam = '50', offset = '0', sortBy = 'createdAt', sortOrder = 'desc' } = req.query;

    // Get current timestamp in seconds for overdue comparison
    const currentTimestamp = Math.floor(Date.now() / 1000);

    // Fetch user role from Firestore
    const userDocRef = doc(db, 'users', userId);
    const userDocSnap = await getDoc(userDocRef);
    const userData = userDocSnap.exists() ? userDocSnap.data() : { role: 'user', name: '' };
    const userRole = userData.role;
    const isAdmin = userRole === 'admin' || userData.admin === true;

    console.log(`User ${userId} (role: ${userRole}) fetching debts. IsAdmin: ${isAdmin}`);

    // All authenticated users can see all debts.
    // Admins and regular users both fetch the full collection.
    console.log('Fetching all debts from collection');
    let q = query(collection(db, 'debts'));

    // Apply status filter if provided (excluding overdue)
    if (status && ['pending', 'paid', 'partially_paid', 'defaulted'].includes(status)) {
      q = query(q, where('status', '==', status));
    }

    // Apply sorting
    q = query(q, orderBy(sortBy, sortOrder));

    // Apply pagination
    const limitNum = parseInt(limitParam, 10);
    const offsetNum = parseInt(offset, 10);
    q = query(q, limit(limitNum));

    if (offsetNum > 0) {
      // Read only the docs up to the cursor (same filters + sort as the main query),
      // instead of downloading the entire collection.
      let cursorQ = query(collection(db, 'debts'));
      if (status && ['pending', 'paid', 'partially_paid', 'defaulted'].includes(status)) {
        cursorQ = query(cursorQ, where('status', '==', status));
      }
      cursorQ = query(cursorQ, orderBy(sortBy, sortOrder), limit(offsetNum));
      const offsetSnapshot = await getDocs(cursorQ);
      const lastVisible = offsetSnapshot.docs[offsetNum - 1];
      if (lastVisible) {
        q = query(q, startAfter(lastVisible));
      }
    }

    // Fetch debts
    console.log('Executing Firestore query...');
    const snapshot = await getDocs(q);
    console.log(`Query execution complete. Found ${snapshot.size} documents in Firestore.`);

    const debts = snapshot.docs.map(doc => {
      const data = doc.data();
      const isOverdue = data.status !== 'deleted' && data.status !== 'defaulted' && data.dueDate && data.dueDate.seconds && data.dueDate.seconds < currentTimestamp && (data.remainingAmount || 0) > 0;
      return {
        id: doc.id,
        ...data,
        status: isOverdue ? 'overdue' : data.status,
        createdAt: data.createdAt,
        lastUpdatedAt: data.lastUpdatedAt,
        lastPaymentDate: data.lastPaymentDate || null,
      };
    });

    // Filter debts for deleted and overdue status
    const activeDebts = debts.filter(debt => debt.status !== 'deleted');
    const filteredDebts = status === 'overdue' ? activeDebts.filter(debt => debt.status === 'overdue') : activeDebts;

    // Get total count for pagination info (server-side count: no documents downloaded)
    const debtsCol = collection(db, 'debts');
    const baseCol = isAdmin ? [debtsCol] : [debtsCol, where('userId', '==', userId)];
    let total;
    if (status === 'overdue') {
      // Overdue needs per-document checks, so only fetch non-paid debts, not everything.
      const totalSnapshot = await getDocs(query(...baseCol, where('remainingAmount', '>', 0)));
      total = totalSnapshot.docs.filter(d => {
        const data = d.data();
        return data.status !== 'deleted' && data.status !== 'defaulted' && data.dueDate && data.dueDate.seconds && data.dueDate.seconds < currentTimestamp;
      }).length;
    } else {
      const all = await getCountFromServer(query(...baseCol));
      const deleted = await getCountFromServer(query(...baseCol, where('status', '==', 'deleted')));
      total = all.data().count - deleted.data().count;
    }

    res.json({
      success: true,
      data: filteredDebts,
      pagination: {
        total,
        limit: limitNum,
        offset: offsetNum,
        hasMore: offsetNum + filteredDebts.length < total,
      },
    });
  } catch (error) {
    console.error('Get debts error:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to retrieve debts',
    });
  }
});

// Batch fetch debts by IDs
router.post('/batch', authenticate, async (req, res) => {
  try {
    const db = getFirestoreApp();
    const userId = req.user.uid;
    const { ids } = req.body;

    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      return res.status(200).json({ success: true, data: [] });
    }

    const uniqueIds = [...new Set(ids.filter(id => typeof id === 'string' && id.length > 0))];
    const CHUNK_SIZE = 30;
    const chunks = [];
    for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
      chunks.push(uniqueIds.slice(i, i + CHUNK_SIZE));
    }

    let allDebts = [];
    for (const chunk of chunks) {
      const q = query(
        collection(db, 'debts'),
        where('userId', '==', userId),
        where('__name__', 'in', chunk)
      );
      const snapshot = await getDocs(q);
      const chunkDebts = snapshot.docs.map(docSnapshot => {
        const data = docSnapshot.data();
        return {
          id: docSnapshot.id,
          ...data,
          createdAt: data.createdAt,
          lastUpdatedAt: data.lastUpdatedAt,
          lastPaymentDate: data.lastPaymentDate || null,
        };
      });
      allDebts = allDebts.concat(chunkDebts);
    }

    res.json({ success: true, data: allDebts });
  } catch (error) {
    console.error('Batch fetch debts error:', error);
    res.status(500).json({ success: false, error: 'Failed to retrieve debts in batch' });
  }
});

// Get debts for a specific customer by phone number or name (for inventory server)
// Get debts for a specific customer by phone number or name (for inventory server)
router.get('/customer-debts', authenticate, async (req, res) => {
  try {
    const db = getFirestoreApp();
    let { phoneNumber, name } = req.query;

    if (!phoneNumber && !name) {
      return res.status(400).json({
        success: false,
        error: 'Either phoneNumber or name query parameter is required',
      });
    }

    // Normalization helper
    const normalize = (phone) => {
      let cleaned = phone.replace(/\s/g, '');
      if (cleaned.startsWith('0')) return '+254' + cleaned.slice(1);
      if (cleaned.startsWith('254') && !cleaned.startsWith('+')) return '+' + cleaned;
      return cleaned;
    };

    // If name looks like a phone number, treat it as one
    if (name && (name.startsWith('0') || name.startsWith('254') || name.startsWith('+254'))) {
      phoneNumber = name;
      name = null;
    }

    let q = query(collection(db, 'debts'));

    if (phoneNumber) {
      const normalizedPhone = normalize(phoneNumber);
      q = query(q, where('storeOwner.phoneNumber', '==', normalizedPhone));
    } else if (name) {
      const searchName = name.trim();
      // Support prefix matching (e.g., "Edward" matches "Edward ")
      q = query(
        q,
        where('storeOwner.name', '>=', searchName),
        where('storeOwner.name', '<=', searchName + '\uf8ff')
      );
    }

    const snapshot = await getDocs(q);
    const debts = snapshot.docs
      .map(doc => ({
        id: doc.id,
        ...doc.data(),
      }))
      .filter(debt => debt.status !== 'deleted');

    console.log(`[customer debts] Found ${debts.length} records for search: ${phoneNumber || name}`);

    res.json({
      success: true,
      data: debts,
    });
  } catch (error) {
    console.error('Fetch customer debts error:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch customer debts',
    });
  }
});

// Get specific debt by ID
router.get('/:id', authenticate, async (req, res) => {
  try {
    const db = getFirestoreApp();
    const { id } = req.params;
    const userId = req.user.uid;

    const docRef = doc(db, 'debts', id);
    const docSnap = await getDoc(docRef);

    if (!docSnap.exists()) {
      return res.status(404).json({
        success: false,
        error: 'Debt not found',
      });
    }

    const debt = docSnap.data();
    const isAdmin = req.user.role === 'admin' || req.user.admin === true;

    // Fetch associated customer record for full details if available
    let customerRecord = null;
    try {
      if (debt.storeOwner && debt.storeOwner.phoneNumber) {
        const customerRef = doc(db, 'customers', debt.storeOwner.phoneNumber);
        const customerSnap = await getDoc(customerRef);
        if (customerSnap.exists()) {
          customerRecord = { id: customerSnap.id, ...customerSnap.data() };
        }
      }
    } catch (custError) {
      console.warn('Could not fetch customer record for debt:', custError.message);
    }

    res.json({
      success: true,
      data: {
        id: docSnap.id,
        ...debt,
        customer: customerRecord,
        createdAt: debt.createdAt,
        lastUpdatedAt: debt.lastUpdatedAt,
        lastPaymentDate: debt.lastPaymentDate || null,
      },
    });
  } catch (error) {
    console.error('Get debt error:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to retrieve debt',
    });
  }
});

// manual payment

router.post('/:id/payment', authenticate, validate(schemas.payment), async (req, res) => {
  try {
    const db = getFirestoreApp();
    const { id } = req.params;
    const userId = req.user.uid;
    const { amount, paymentMethod, phoneNumber, chequeNumber, bankName, chequeDate, paymentDate, createdBy, transactionCode, bankDetails } = req.body;

    const debtDoc = doc(db, 'debts', id);
    const debtSnapshot = await getDoc(debtDoc);

    if (!debtSnapshot.exists()) {
      return res.status(404).json({
        success: false,
        error: 'Debt not found',
      });
    }

    const debt = debtSnapshot.data();

    const isAdmin = req.user.role === 'admin' || req.user.admin === true;

    if (debt.status === 'paid') {
      return res.status(400).json({
        success: false,
        error: 'Debt is already fully paid',
      });
    }

    if (!debt.manualPaymentRequested) {
      return res.status(400).json({
        success: false,
        error: 'Manual payment request required before processing payment',
      });
    }

    // Process payment directly (no external payment service needed)
    const newPaidAmount = (debt.paidAmount || 0) + amount;
    const newRemainingAmount = Math.max(0, debt.amount - newPaidAmount);
    const newStatus = defaulting.statusAfterPayment(debt.status, newRemainingAmount);

    // Use 'manual_mpesa' for mpesa payment method in debt record
    const effectivePaymentMethod = paymentMethod === 'mpesa' ? 'manual_mpesa' : paymentMethod;

    // Prepare debt update data
    const debtUpdateData = {
      status: newStatus,
      paidAmount: newPaidAmount,
      remainingAmount: newRemainingAmount,
      paymentMethod: effectivePaymentMethod,
      paidPaymentMethod: effectivePaymentMethod,
      lastPaymentDate: new Date(),
      lastUpdatedAt: new Date(),
      manualPaymentRequested: false,
      ...(debt.status === 'defaulted' && newStatus === 'paid' ? { recoveredAfterDefault: true } : {}),
    };

    // Append bankDetails object to existing array if payment method is bank
    if (paymentMethod === 'bank' && bankDetails) {
      debtUpdateData.bankDetails = arrayUnion(bankDetails);
    }

    await updateDoc(debtDoc, debtUpdateData);

    // Log the payment with original paymentMethod
    const paymentLogData = {
      debtId: id,
      amount: amount,
      paymentMethod: paymentMethod,
      reference: debt.debtCode,
      success: true,
      phoneNumber: phoneNumber,
      accountNumber: debt.debtCode,
      processedAt: new Date(),
      manualProcessed: true,
      createdBy: createdBy,
      paymentDate: paymentMethod === 'cheque' ? chequeDate : paymentDate
    };

    // Conditionally add fields based on payment method
    if (paymentMethod === 'cheque') {
      paymentLogData.chequeNumber = chequeNumber;
      paymentLogData.bankName = bankName;
      paymentLogData.chequeDate = chequeDate;
    } else if (paymentMethod === 'bank') {
      if (bankDetails) {
        paymentLogData.bankName = bankDetails.bankName;
        paymentLogData.transactionCode = bankDetails.transactionCode;
        paymentLogData.bankDetails = bankDetails; // Store bankDetails object
      } else {
        return res.status(400).json({
          success: false,
          error: 'bankDetails object is required for bank payments',
        });
      }
    } else if (paymentMethod === 'mpesa') {
      paymentLogData.transactionCode = transactionCode;
    } else if (paymentMethod === 'cash') {
      paymentLogData.receiptNumber = req.body.receiptNumber;
    }

    await addDoc(collection(db, 'payment_logs'), paymentLogData);

    // Send SMS confirmation to store owner
    const confirmationMessage = smsService.generatePaymentConfirmationSMS(debt, amount, paymentMethod);
    const smsResult = await smsService.sendSMS(
      debt.storeOwner.phoneNumber,
      confirmationMessage,
      userId,
      id,
    );

    const updatedDebt = {
      id,
      ...debt,
      status: newStatus,
      paidAmount: newPaidAmount,
      remainingAmount: newRemainingAmount,
      paymentMethod: effectivePaymentMethod,
      lastPaymentDate: new Date(),
      lastUpdatedAt: new Date(),
      ...(paymentMethod === 'bank' && bankDetails && { bankDetails: [...(debt.bankDetails || []), bankDetails] }),
    };

    res.json({
      success: true,
      data: updatedDebt,
      payment: {
        success: true,
        amount: amount,
        method: paymentMethod,
        status: newStatus
      },
      sms: smsResult.data,
    });

    // Webhook update to inventory backend
    try {
      const inventoryBackendUrl = process.env.INVENTORY_BACKEND_URL || 'http://localhost:8080';
      const webhookPayload = {
        debtCode: debt.debtCode,
        status: defaulting.webhookStatus(newStatus),
        paidAmount: amount,
        paymentMethod: paymentMethod,
        paymentDate: paymentDate || new Date(),
        ...(paymentMethod === 'bank' && bankDetails?.bankName ? { bankName: bankDetails.bankName } : {}),
        ...(paymentMethod === 'cheque' && bankName ? { bankName } : {})
      };
      console.log(`🔗 Sending webhook update to inventory backend: ${inventoryBackendUrl}`);
      console.log('📦 Webhook payload:', JSON.stringify(webhookPayload, null, 2));

      await axios.post(`${inventoryBackendUrl}/api/v1/sales/webhook/debt-update`, webhookPayload);

      console.log('✅ Webhook update successful');
    } catch (webhookError) {
      console.error('❌ Webhook update failed:', webhookError.message);
      // Non-blocking error, we already returned success to the client
    }
  } catch (error) {
    console.error('Process payment error:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to process payment',
    });
  }
});

// Request manual payment
router.post('/:debtId/manual-request', authenticate, async (req, res) => {
  try {
    const db = getFirestoreApp();
    const { debtId } = req.params;
    const userId = req.user.uid;

    const debtRef = doc(db, 'debts', debtId);
    const debtDoc = await getDoc(debtRef);

    if (!debtDoc.exists()) {
      return res.status(404).json({ success: false, error: 'Debt not found' });
    }

    const debt = debtDoc.data();
    const isAdmin = req.user.role === 'admin' || req.user.admin === true;

    if (debt.status === 'paid') {
      return res.status(400).json({ success: false, error: 'Debt is already fully paid' });
    }

    if (debt.manualPaymentRequested) {
      return res.status(400).json({ success: false, error: 'Manual payment already requested' });
    }

    // dueDate is stored as a Firestore Timestamp ({ seconds, nanoseconds }), so new Date(dueDate) is "Invalid Date"
    const rawDue = debt.dueDate;
    const dueObj = rawDue && typeof rawDue.toDate === 'function'
      ? rawDue.toDate()
      : rawDue && rawDue.seconds
        ? new Date(rawDue.seconds * 1000)
        : rawDue ? new Date(rawDue) : null;
    const dueText = dueObj && !isNaN(dueObj.getTime()) ? dueObj.toLocaleDateString('en-GB') : 'N/A';
    const outstanding = debt.remainingAmount ?? debt.amount;
    const smsMessage = `Manual payment requested for debt #${debt.debtCode}. Store: ${debt.store?.name || 'N/A'}, Owner: ${debt.storeOwner?.name || 'N/A'}, Amount: KES ${debt.amount}, Outstanding: KES ${outstanding}, Due: ${dueText}. Please approve.`;
    await smsService.sendSMS('+254715046894', smsMessage, userId, debtId);

    await updateDoc(debtRef, { manualPaymentRequested: true });

    res.json({ success: true, data: { manualPaymentRequested: true } });
  } catch (error) {
    console.error('Error requesting manual payment:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// Update debt status (for manual updates like cheque clearance)
router.patch('/:id/status', authenticate, async (req, res) => {
  try {
    const db = getFirestoreApp();
    const { id } = req.params;
    const { status, notes } = req.body;
    const userId = req.user.uid;

    if (!['pending', 'paid', 'partially_paid', 'overdue'].includes(status)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid status',
      });
    }

    const debtDoc = doc(db, 'debts', id);
    const debtSnapshot = await getDoc(debtDoc);

    if (!debtSnapshot.exists()) {
      return res.status(404).json({
        success: false,
        error: 'Debt not found',
      });
    }

    const debt = debtSnapshot.data();

    const isAdmin = req.user.role === 'admin' || req.user.admin === true;

    await updateDoc(debtDoc, {
      status,
      notes: notes || debt.notes || '',
      lastUpdatedAt: new Date(),
    });

    res.json({
      success: true,
      data: {
        id,
        ...debt,
        status,
        notes: notes || debt.notes || '',
        lastUpdatedAt: new Date(),
      },
    });

    // Webhook update to inventory backend
    try {
      const inventoryBackendUrl = process.env.INVENTORY_BACKEND_URL || 'http://localhost:8080';
      console.log(`🔗 Sending status webhook update to inventory backend: ${inventoryBackendUrl}`);

      await axios.post(`${inventoryBackendUrl}/api/v1/sales/webhook/debt-update`, {
        debtCode: debt.debtCode,
        status: status,
        paidAmount: 0, // No payment in status update
        paymentDate: new Date()
      });

      console.log('✅ Status webhook update successful');
    } catch (webhookError) {
      console.error('❌ Status webhook update failed:', webhookError.message);
    }
  } catch (error) {
    console.error('Update debt status error:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to update debt status',
    });
  }
});

// Update debt details
router.patch('/:id', authenticate, async (req, res) => {
  try {
    const db = getFirestoreApp();
    const { id } = req.params;
    const userId = req.user.uid;
    const updateData = { ...req.body, lastUpdatedAt: new Date() };

    // Remove immutable fields if present
    delete updateData.id;
    delete updateData.debtCode;
    delete updateData.createdAt;

    const debtDoc = doc(db, 'debts', id);
    const debtSnapshot = await getDoc(debtDoc);

    if (!debtSnapshot.exists()) {
      return res.status(404).json({ success: false, error: 'Debt not found' });
    }

    const debt = debtSnapshot.data();
    const isAdmin = req.user.role === 'admin' || req.user.admin === true;


    await updateDoc(debtDoc, updateData);

    res.json({
      success: true,
      data: { id, ...debt, ...updateData }
    });
  } catch (error) {
    console.error('Update debt error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Delete debt record (soft delete)
router.delete('/:id', authenticate, async (req, res) => {
  try {
    const db = getFirestoreApp();
    const { id } = req.params;
    const userId = req.user.uid;

    const debtDoc = doc(db, 'debts', id);
    const debtSnapshot = await getDoc(debtDoc);

    if (!debtSnapshot.exists()) {
      return res.status(404).json({
        success: false,
        error: 'Debt not found',
      });
    }

    const debt = debtSnapshot.data();

    const isAdmin = req.user.role === 'admin' || req.user.admin === true;
    if (debt.userId !== userId && !isAdmin) {
      return res.status(403).json({
        success: false,
        error: 'Access denied',
      });
    }

    if (debt.status === 'deleted') {
      return res.json({
        success: true,
        message: 'Debt record already deleted',
      });
    }

    if ((debt.paidAmount || 0) > 0) {
      return res.status(400).json({
        success: false,
        error: 'Cannot delete debt with payments',
      });
    }

    await updateDoc(debtDoc, {
      status: 'deleted',
      deletedAt: new Date(),
      lastUpdatedAt: new Date(),
    });

    res.json({
      success: true,
      message: 'Debt record deleted successfully',
    });
  } catch (error) {
    console.error('Delete debt error:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to delete debt',
    });
  }
});

// Add this new route to handle resending invoice SMS
router.post('/:id/resend-invoice-sms', authenticate, async (req, res) => {
  try {
    const db = getFirestoreApp();
    const { id } = req.params;
    const userId = req.user.uid;

    // Get the debt document
    const debtDoc = doc(db, 'debts', id);
    const debtSnapshot = await getDoc(debtDoc);

    if (!debtSnapshot.exists()) {
      return res.status(404).json({
        success: false,
        error: 'Debt not found'
      });
    }

    const debt = {
      id: debtSnapshot.id,
      ...debtSnapshot.data(),
      // Ensure remainingAmount is properly set
      remainingAmount: debtSnapshot.data().remainingAmount ||
        (debtSnapshot.data().amount - (debtSnapshot.data().paidAmount || 0))
    };

    // Check ownership
    const isAdmin = req.user.role === 'admin' || req.user.admin === true;

    if (debt.remainingAmount <= 0) {
      return res.status(400).json({
        success: false,
        error: 'Debt is already fully paid'
      });
    }

    // Generate and send invoice SMS with remaining amount
    const smsMessage = smsService.generateInvoiceSMS(debt, debt.storeOwner.phoneNumber);
    const smsResult = await smsService.sendSMS(
      debt.storeOwner.phoneNumber,
      smsMessage,
      userId,
      id
    );

    // Update last SMS sent timestamp
    await updateDoc(debtDoc, {
      lastInvoiceSMSSent: new Date(),
      lastUpdatedAt: new Date()
    });

    res.json({
      success: true,
      message: 'Invoice SMS resent successfully',
      sms: smsResult
    });

  } catch (error) {
    console.error('Resend invoice SMS error:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to resend invoice SMS'
    });
  }
});
// New reconciliation endpoint
router.post('/reconcile', authenticate, async (req, res) => {

});

// ---------------------------------------------------------------------------
// Defaulted debts (admin only)
// A defaulted debt is one an admin is sure will not be paid back. It is left out
// of the outstanding total, but it can still be paid later or restored.
// ---------------------------------------------------------------------------
const isVerifiedAdmin = (user) =>
  !!user && user.viaToken === true && (user.role === 'admin' || user.admin === true);

router.post('/:id/default', authenticate, async (req, res) => {
  try {
    if (!isVerifiedAdmin(req.user)) {
      return res.status(403).json({ success: false, error: 'Only admins can default a debt' });
    }
    const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';
    if (reason.length < 5 || reason.length > 300) {
      return res.status(400).json({ success: false, error: 'Please give a reason (5 to 300 characters)' });
    }

    const db = getFirestoreApp();
    const { id } = req.params;
    const debtRef = doc(db, 'debts', id);
    const snap = await getDoc(debtRef);
    if (!snap.exists()) {
      return res.status(404).json({ success: false, error: 'Debt not found' });
    }
    const debt = snap.data();

    const nowSeconds = Math.floor(Date.now() / 1000);
    const check = defaulting.checkCanDefault(debt, nowSeconds);
    if (!check.ok) {
      return res.status(400).json({ success: false, error: check.error });
    }

    const now = new Date();
    const defaultedAmount = debt.remainingAmount ?? debt.amount ?? 0;
    const update = {
      status: 'defaulted',
      statusBeforeDefault: debt.status || 'pending',
      defaultReason: reason,
      defaultedAt: now,
      defaultedBy: req.user.uid,
      defaultedByName: req.user.name || req.user.email || req.user.uid,
      defaultedAmount,
      lastUpdatedAt: now,
      defaultHistory: arrayUnion({
        action: 'defaulted',
        reason,
        by: req.user.uid,
        byName: req.user.name || req.user.email || req.user.uid,
        at: now,
        amount: defaultedAmount,
      }),
    };
    await updateDoc(debtRef, update);

    res.json({ success: true, data: { id, ...debt, ...update } });
  } catch (error) {
    console.error('Default debt error:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to default debt' });
  }
});

router.post('/:id/restore', authenticate, async (req, res) => {
  try {
    if (!isVerifiedAdmin(req.user)) {
      return res.status(403).json({ success: false, error: 'Only admins can restore a defaulted debt' });
    }
    const db = getFirestoreApp();
    const { id } = req.params;
    const debtRef = doc(db, 'debts', id);
    const snap = await getDoc(debtRef);
    if (!snap.exists()) {
      return res.status(404).json({ success: false, error: 'Debt not found' });
    }
    const debt = snap.data();
    if (debt.status !== 'defaulted') {
      return res.status(400).json({ success: false, error: 'This debt is not defaulted' });
    }

    const now = new Date();
    const update = {
      status: defaulting.statusForRestore(debt),
      lastUpdatedAt: now,
      defaultHistory: arrayUnion({
        action: 'restored',
        by: req.user.uid,
        byName: req.user.name || req.user.email || req.user.uid,
        at: now,
        amount: debt.remainingAmount ?? debt.amount ?? 0,
      }),
    };
    await updateDoc(debtRef, update);

    res.json({ success: true, data: { id, ...debt, ...update } });
  } catch (error) {
    console.error('Restore debt error:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to restore debt' });
  }
});


module.exports = router;
