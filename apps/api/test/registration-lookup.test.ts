import { describe, expect, it } from 'vitest';
import { api, authToken, hasDatabase } from './helpers.js';

/**
 * Registration pickers.
 *
 * Staff type a participant's full name ("Kevin Test"), so the picker has to
 * match across the first/last boundary — searching each column separately
 * returns nothing for a whole name. Read-only: it only queries existing data.
 */

async function get(path: string) {
  const token = await authToken();
  return api.get(path).set('Authorization', `Bearer ${token}`);
}

describe.skipIf(!hasDatabase)('registration lookups', () => {
  it('finds a participant by their whole name', async () => {
    const first = await get('/api/registrations/lookup-participants?q=a');
    expect(first.status).toBe(200);

    const sample = first.body.data[0] as { id: number; label: string } | undefined;
    if (!sample) return;

    const name = sample.label.split(' · ')[0];
    const res = await get(
      `/api/registrations/lookup-participants?q=${encodeURIComponent(name)}`,
    );

    expect(res.status).toBe(200);
    expect((res.body.data as { id: number }[]).map((r) => r.id)).toContain(sample.id);
  });
});
