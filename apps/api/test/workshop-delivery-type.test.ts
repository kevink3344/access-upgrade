import { describe, expect, it } from 'vitest';
import { api, authToken, authedGet, hasDatabase } from './helpers.js';

/**
 * Workshop type (In person / Virtual / Off-site).
 *
 * The field is optional and stored as constrained text on
 * core.Workshop.DeliveryType (migration 037). These tests create their own
 * workshops and delete them again, so a failed run cannot leave rows behind.
 */
describe.skipIf(!hasDatabase)('workshop delivery type', () => {
  async function create(body: Record<string, unknown>): Promise<number | null> {
    const token = await authToken();
    const res = await api
      .post('/api/workshops')
      .set('Authorization', `Bearer ${token}`)
      .send({ workshopCode: 'ZZTEST', ...body });
    return res.status === 201 ? (res.body.workshopId as number) : null;
  }

  async function remove(id: number) {
    const token = await authToken();
    await api.delete(`/api/workshops/${id}`).set('Authorization', `Bearer ${token}`);
  }

  for (const type of ['inPerson', 'virtual', 'offSite'] as const) {
    it(`round-trips ${type} through create and read`, async () => {
      const id = await create({ deliveryType: type });
      expect(id).not.toBeNull();
      try {
        const res = await authedGet(`/api/workshops/${id}`);
        expect(res.status).toBe(200);
        expect(res.body.DeliveryType).toBe(type);
      } finally {
        await remove(id!);
      }
    });
  }

  it('accepts no type at all, and reads it back as null', async () => {
    const id = await create({});
    expect(id).not.toBeNull();
    try {
      const res = await authedGet(`/api/workshops/${id}`);
      expect(res.body.DeliveryType).toBeNull();
    } finally {
      await remove(id!);
    }
  });

  it('rejects free text rather than letting the CHECK constraint fail', async () => {
    const token = await authToken();
    const res = await api
      .post('/api/workshops')
      .set('Authorization', `Bearer ${token}`)
      .send({ deliveryType: 'in person' });
    expect(res.status).toBe(422);
  });

  it('leaves other columns alone when only the type changes', async () => {
    const id = await create({});
    expect(id).not.toBeNull();
    try {
      const token = await authToken();
      await api
        .patch(`/api/workshops/${id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ deliveryType: 'virtual' });
      const res = await authedGet(`/api/workshops/${id}`);
      expect(res.body.DeliveryType).toBe('virtual');
      expect(res.body.WorkshopCode).toBe('ZZTEST');
    } finally {
      await remove(id!);
    }
  });

  it('is returned by the calendar and the list', async () => {
    const list = await authedGet('/api/workshops?pageSize=1');
    expect(list.status).toBe(200);
    expect(list.body.data[0]).toHaveProperty('deliveryType');

    const cal = await authedGet('/api/workshops/calendar?from=2026-11-01&to=2026-11-30');
    expect(cal.status).toBe(200);
    expect(cal.body.data[0]).toHaveProperty('deliveryType');
  });

  it('filters the list by type', async () => {
    const id = await create({ deliveryType: 'offSite' });
    expect(id).not.toBeNull();
    try {
      const res = await authedGet('/api/workshops?deliveryType=offSite&pageSize=200');
      expect(res.status).toBe(200);
      expect(res.body.data.every((r: { deliveryType: string }) => r.deliveryType === 'offSite')).toBe(
        true,
      );
    } finally {
      await remove(id!);
    }
  });
});
