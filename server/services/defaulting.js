// Rules for "defaulted" debts: debts an admin is confident will not be paid back.
// A defaulted debt is not counted as outstanding, but it can still be paid later.

const DAY_SECONDS = 86400;
// A debt must be overdue at least this many days before an admin can default it.
const MIN_OVERDUE_DAYS = parseInt(process.env.DEFAULT_MIN_OVERDUE_DAYS, 10) || 30;

const toSeconds = (ts) => {
  if (ts == null) return null;
  if (typeof ts.seconds === 'number') return ts.seconds;
  if (typeof ts._seconds === 'number') return ts._seconds;
  if (ts instanceof Date) return Math.floor(ts.getTime() / 1000);
  if (typeof ts === 'number') return ts;
  return null;
};

const remainingOf = (debt) => debt.remainingAmount ?? debt.amount ?? 0;

const daysOverdue = (debt, nowSeconds) => {
  const due = toSeconds(debt.dueDate);
  if (!due) return 0;
  return Math.max(0, Math.floor((nowSeconds - due) / DAY_SECONDS));
};

// Returns { ok: true } or { ok: false, error }
const checkCanDefault = (debt, nowSeconds) => {
  if (debt.status === 'deleted') return { ok: false, error: 'Debt not found' };
  if (debt.status === 'defaulted') return { ok: false, error: 'Debt is already defaulted' };
  if (debt.status === 'paid' || remainingOf(debt) <= 0) {
    return { ok: false, error: 'Only debts with an unpaid balance can be defaulted' };
  }
  const days = daysOverdue(debt, nowSeconds);
  if (days < MIN_OVERDUE_DAYS) {
    return {
      ok: false,
      error: `A debt must be overdue for at least ${MIN_OVERDUE_DAYS} days before it can be defaulted (this one is ${days} days overdue)`,
    };
  }
  return { ok: true, daysOverdue: days };
};

// A defaulted debt stays defaulted after a part payment, and becomes paid once cleared.
const statusAfterPayment = (previousStatus, newRemaining) => {
  if (newRemaining <= 0) return 'paid';
  return previousStatus === 'defaulted' ? 'defaulted' : 'partially_paid';
};

const statusForRestore = (debt) => {
  if (remainingOf(debt) <= 0) return 'paid';
  return (debt.paidAmount || 0) > 0 ? 'partially_paid' : 'pending';
};

// The POS only knows the original statuses, so it sees a defaulted debt as partially paid.
const webhookStatus = (status) => (status === 'defaulted' ? 'partially_paid' : status);

module.exports = {
  MIN_OVERDUE_DAYS,
  toSeconds,
  daysOverdue,
  checkCanDefault,
  statusAfterPayment,
  statusForRestore,
  webhookStatus,
};
