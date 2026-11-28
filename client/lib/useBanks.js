import { useState, useEffect } from 'react';
import { apiService } from './api';

// Used until the list loads, or if the request fails
export const DEFAULT_BANKS = ['Equity', 'Old KCB', 'New KCB', 'Old Absa', 'New Absa', 'Family'];

let cachedBanks = null;
let inflight = null;

export function clearBanksCache() {
  cachedBanks = null;
}

// Returns the list of bank names (managed by admins in Manage Resources).
export function useBanks() {
  const [banks, setBanks] = useState(cachedBanks || DEFAULT_BANKS);

  useEffect(() => {
    let cancelled = false;

    if (cachedBanks) {
      setBanks(cachedBanks);
      return undefined;
    }

    if (!inflight) {
      inflight = apiService.config.getBanks()
        .then((res) => {
          const names = (res.data?.data || []).map((b) => b.name).filter(Boolean);
          if (names.length) {
            cachedBanks = names;
            return names;
          }
          return DEFAULT_BANKS;
        })
        .catch(() => DEFAULT_BANKS)
        .finally(() => { inflight = null; });
    }

    inflight.then((names) => { if (!cancelled) setBanks(names); });
    return () => { cancelled = true; };
  }, []);

  return banks;
}
