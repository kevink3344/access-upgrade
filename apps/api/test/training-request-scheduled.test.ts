import { describe, expect, it } from 'vitest';
import { query, sql } from '../src/db.js';
import { api, authToken, authedGet, hasDatabase } from './helpers.js';

/**
 * Linking a workshop or a TPC Universal to a training request (the Scheduled
 * workshops tab).
 *
 * These tests create their own request and workshop rows and delete them
 * again, so a failed run cannot leave rows behind. The link table's primary
 * key is migration 042; the duplicate test depends on it.
 */
describe.skipIf(!hasDatabase)('training request scheduled links', () => {
  async function createRequest(overrides: Record<string, unknown> = {}): Promise<number> {
    const token = await authToken();
    const res = await api
      .post('/api/training-requests')
      .set('Authorization', `Bearer ${token}`)
      .send({ requestedBy: 'ZZ Test', ...overrides });
    expect(res.status).toBe(201);
    return res.body.trainingRequestId as number;
  }

  async function createWorkshop(): Promise<number> {
    const token = await authToken();
    const res = await api
      .post('/api/workshops')
      .set('Authorization', `Bearer ${token}`)
      .send({ workshopCode: 'ZZLINK' });
    expect(res.status).toBe(201);
    return res.body.workshopId as number;
  }

  /**
   * A fresh TPC Universal whose TrainingRequestID does not collide with any
   * WorkshopID. The link table stores either kind in its WorkshopID column,
   * and the detail query reads a link as a TPC Universal only when no
   * workshop has that id — so the test needs an id that is not a workshop.
   */
  async function createTpcRequest(): Promise<number> {
    const token = await authToken();
    const res = await api
      .post('/api/training-requests')
      .set('Authorization', `Bearer ${token}`)
      .send({ requestedBy: 'ZZ TPC Test' });
    expect(res.status).toBe(201);
    const id = res.body.trainingRequestId as number;
    const clash = await query<{ n: number }>(
      'SELECT COUNT(*) AS n FROM core.Workshop WHERE WorkshopID = @id',
      { id: { type: sql.Int, value: id } },
    );
    if ((clash.recordset[0]?.n ?? 0) > 0) {
      // Fall back to a high id that is past every workshop.
      const maxW = await query<{ m: number }>('SELECT MAX(WorkshopID) AS m FROM core.Workshop');
      const maxT = await query<{ m: number }>('SELECT MAX(TrainingRequestID) AS m FROM core.TrainingRequest');
      const next = Math.max(maxW.recordset[0]!.m ?? 0, maxT.recordset[0]!.m ?? 0) + 1;
      await query(
        `INSERT INTO core.TrainingRequest (TrainingRequestID, RequestedBy, IsActive)
         VALUES (@id, 'ZZ TPC Test', 1)`,
        { id: { type: sql.Int, value: next } },
      );
      return next;
    }
    return id;
  }

  /** Makes `trainingRequestId` a TPC Universal by giving it a tpcRequest answer. */
  async function makeTpc(trainingRequestId: number): Promise<void> {
    await query(
      `INSERT INTO core.FormTemplate (FormTemplateID, Name, Kind, CreatedBy)
       SELECT ISNULL(MAX(FormTemplateID), 0) + 1, 'ZZ TPC test', 'tpcRequest', 'zz-test'
         FROM core.FormTemplate WITH (UPDLOCK, HOLDLOCK)`,
    );
    const template = await query<{ id: number }>(
      `SELECT FormTemplateID AS id FROM core.FormTemplate WHERE Name = 'ZZ TPC test'`,
    );
    const templateId = template.recordset[0]!.id;
    await query(
      `INSERT INTO core.FormTemplateVersion (FormTemplateVersionID, FormTemplateID, VersionNumber, CreatedBy)
       SELECT ISNULL(MAX(FormTemplateVersionID), 0) + 1, @tid, 1, 'zz-test'
         FROM core.FormTemplateVersion WITH (UPDLOCK, HOLDLOCK)`,
      { tid: { type: sql.Int, value: templateId } },
    );
    const version = await query<{ id: number }>(
      `SELECT TOP 1 FormTemplateVersionID AS id FROM core.FormTemplateVersion
        WHERE FormTemplateID = @tid ORDER BY FormTemplateVersionID DESC`,
      { tid: { type: sql.Int, value: templateId } },
    );
    const versionId = version.recordset[0]!.id;
    await query(
      `INSERT INTO core.FormQuestion (FormQuestionID, FormTemplateVersionID, QuestionKey, Label, FieldType, SortOrder)
       SELECT ISNULL(MAX(FormQuestionID), 0) + 1, @vid, 'agency', 'School', 'agency', 0
         FROM core.FormQuestion WITH (UPDLOCK, HOLDLOCK)`,
      { vid: { type: sql.Int, value: versionId } },
    );
    const question = await query<{ id: number }>(
      `SELECT TOP 1 FormQuestionID AS id FROM core.FormQuestion
        WHERE FormTemplateVersionID = @vid ORDER BY FormQuestionID DESC`,
      { vid: { type: sql.Int, value: versionId } },
    );
    const questionId = question.recordset[0]!.id;
    await query(
      `INSERT INTO core.FormAnswer (FormAnswerID, TrainingRequestID, FormQuestionID, AnswerText)
       SELECT ISNULL(MAX(FormAnswerID), 0) + 1, @trid, @qid, 'ZZ TPC'
         FROM core.FormAnswer WITH (UPDLOCK, HOLDLOCK)`,
      {
        trid: { type: sql.Int, value: trainingRequestId },
        qid: { type: sql.Int, value: questionId },
      },
    );
  }

  async function removeTpcFixture(trainingRequestId: number): Promise<void> {
    await query('DELETE FROM core.FormAnswer WHERE TrainingRequestID = @id', {
      id: { type: sql.Int, value: trainingRequestId },
    });
    await query(
      `DELETE FROM core.FormQuestion WHERE FormTemplateVersionID IN
         (SELECT FormTemplateVersionID FROM core.FormTemplateVersion
           WHERE FormTemplateID IN (SELECT FormTemplateID FROM core.FormTemplate WHERE Name = 'ZZ TPC test'))`,
    );
    await query(
      `DELETE FROM core.FormTemplateVersion
        WHERE FormTemplateID IN (SELECT FormTemplateID FROM core.FormTemplate WHERE Name = 'ZZ TPC test')`,
    );
    await query(`DELETE FROM core.FormTemplate WHERE Name = 'ZZ TPC test'`);
  }

  async function cleanup(requestId: number, targetId: number) {
    const token = await authToken();
    await api
      .delete(`/api/training-requests/${requestId}/scheduled/${targetId}`)
      .set('Authorization', `Bearer ${token}`);
    await api.delete(`/api/workshops/${targetId}`).set('Authorization', `Bearer ${token}`);
    await api.delete(`/api/training-requests/${requestId}`).set('Authorization', `Bearer ${token}`);
  }

  it('links a workshop and shows it on the request detail', async () => {
    const requestId = await createRequest();
    const workshopId = await createWorkshop();
    try {
      const token = await authToken();
      const res = await api
        .post(`/api/training-requests/${requestId}/scheduled`)
        .set('Authorization', `Bearer ${token}`)
        .send({ workshopId });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ trainingRequestId: requestId, workshopId });

      const detail = await authedGet(`/api/training-requests/${requestId}`);
      expect(detail.status).toBe(200);
      expect(detail.body.scheduled.map((s: { WorkshopID: number }) => s.WorkshopID)).toContain(
        workshopId,
      );
      expect(detail.body.scheduled[0].LinkKind).toBe('workshop');
    } finally {
      await cleanup(requestId, workshopId);
    }
  });

  it('rejects a duplicate link with 409', async () => {
    const requestId = await createRequest();
    const workshopId = await createWorkshop();
    try {
      const token = await authToken();
      const first = await api
        .post(`/api/training-requests/${requestId}/scheduled`)
        .set('Authorization', `Bearer ${token}`)
        .send({ workshopId });
      expect(first.status).toBe(201);

      const second = await api
        .post(`/api/training-requests/${requestId}/scheduled`)
        .set('Authorization', `Bearer ${token}`)
        .send({ workshopId });
      expect(second.status).toBe(409);
      expect(second.body.message).toMatch(/already linked/i);
    } finally {
      await cleanup(requestId, workshopId);
    }
  });

  it('rejects a workshop that does not exist with 404', async () => {
    const requestId = await createRequest();
    try {
      const token = await authToken();
      const res = await api
        .post(`/api/training-requests/${requestId}/scheduled`)
        .set('Authorization', `Bearer ${token}`)
        .send({ workshopId: 999999999 });
      expect(res.status).toBe(404);
    } finally {
      await query('DELETE FROM core.TrainingRequest WHERE TrainingRequestID = @id', {
        id: { type: sql.Int, value: requestId },
      });
    }
  });

  it('unlinking keeps the workshop', async () => {
    const requestId = await createRequest();
    const workshopId = await createWorkshop();
    try {
      const token = await authToken();
      await api
        .post(`/api/training-requests/${requestId}/scheduled`)
        .set('Authorization', `Bearer ${token}`)
        .send({ workshopId });

      const del = await api
        .delete(`/api/training-requests/${requestId}/scheduled/${workshopId}`)
        .set('Authorization', `Bearer ${token}`);
      expect(del.status).toBe(204);

      const workshop = await authedGet(`/api/workshops/${workshopId}`);
      expect(workshop.status).toBe(200);
    } finally {
      await cleanup(requestId, workshopId);
    }
  });

  it('links a TPC Universal and shows it on the detail', async () => {
    const requestId = await createRequest();
    const tpcId = await createTpcRequest();
    try {
      await makeTpc(tpcId);

      const token = await authToken();
      const res = await api
        .post(`/api/training-requests/${requestId}/scheduled`)
        .set('Authorization', `Bearer ${token}`)
        .send({ tpcRequestId: tpcId });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ trainingRequestId: requestId, tpcRequestId: tpcId });

      const detail = await authedGet(`/api/training-requests/${requestId}`);
      const row = detail.body.scheduled.find((s: { WorkshopID: number }) => s.WorkshopID === tpcId);
      expect(row).toBeTruthy();
      expect(row.LinkKind).toBe('tpcRequest');

      // The linkable search leaves out what is already linked.
      const linkable = await authedGet(`/api/training-requests/${requestId}/linkable`);
      expect(linkable.status).toBe(200);
      expect(
        linkable.body.data.some(
          (t: { kind: string; id: number }) => t.kind === 'tpcRequest' && t.id === tpcId,
        ),
      ).toBe(false);
    } finally {
      const token = await authToken();
      await api
        .delete(`/api/training-requests/${requestId}/scheduled/${tpcId}`)
        .set('Authorization', `Bearer ${token}`);
      await removeTpcFixture(tpcId);
      await query('DELETE FROM core.TrainingRequest WHERE TrainingRequestID IN (@a, @b)', {
        a: { type: sql.Int, value: requestId },
        b: { type: sql.Int, value: tpcId },
      });
    }
  });

  it('rejects linking a request to itself', async () => {
    const requestId = await createRequest();
    try {
      const token = await authToken();
      const res = await api
        .post(`/api/training-requests/${requestId}/scheduled`)
        .set('Authorization', `Bearer ${token}`)
        .send({ tpcRequestId: requestId });
      expect(res.status).toBe(422);
    } finally {
      await query('DELETE FROM core.TrainingRequest WHERE TrainingRequestID = @id', {
        id: { type: sql.Int, value: requestId },
      });
    }
  });

  it('the linkable search returns workshops and TPC Universals', async () => {
    const requestId = await createRequest();
    const workshopId = await createWorkshop();
    try {
      const res = await authedGet(`/api/training-requests/${requestId}/linkable`);
      expect(res.status).toBe(200);
      expect(res.body.data.some((t: { kind: string }) => t.kind === 'workshop')).toBe(true);
      expect(res.body.data.some((t: { kind: string }) => t.kind === 'tpcRequest')).toBe(true);
    } finally {
      await cleanup(requestId, workshopId);
    }
  });
});
