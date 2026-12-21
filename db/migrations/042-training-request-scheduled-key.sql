-- =====================================================================
--  042 — Key the training-request / workshop link
-- =====================================================================
--  core.TrainingRequestScheduled was created without a key: the same
--  (request, workshop) pair could be inserted twice, and no row could be
--  addressed on its own for unlinking.
--
--  The loaded data is already unique (checked 2026-11-28: 84 rows, 84
--  distinct pairs, no NULLs), so the pair becomes the primary key directly
--  -- no surrogate id and no filtered index are needed.
--
--  The API addresses a link by its pair (DELETE /api/training-requests/:id/
--  scheduled/:workshopId) and a duplicate insert fails on the key, which
--  the route turns into a 409.
--
--  Idempotent: safe to run twice.
-- =====================================================================

SET NOCOUNT ON;
GO

-- The ALTER COLUMN and the ADD CONSTRAINT must be separate batches: SQL Server
-- compiles a batch before running it, so it still sees the columns as nullable
-- when it validates the PRIMARY KEY in the same batch.
--
-- The guard is on the key, not the column, so a re-run does not try to alter a
-- column that is already NOT NULL (which SQL Server rejects).
IF NOT EXISTS (
    SELECT 1
      FROM sys.key_constraints
     WHERE name = 'PK_TrainingRequestScheduled'
       AND parent_object_id = OBJECT_ID('core.TrainingRequestScheduled')
)
BEGIN
    -- NULLs would become NOT NULL here; the data has none, and the ALTER
    -- fails loudly rather than silently dropping a row if that changes.
    ALTER TABLE core.TrainingRequestScheduled
        ALTER COLUMN TrainingRequestID INT NOT NULL;
    ALTER TABLE core.TrainingRequestScheduled
        ALTER COLUMN WorkshopID INT NOT NULL;
    PRINT 'made TrainingRequestScheduled columns NOT NULL';
END
ELSE
    PRINT 'PK_TrainingRequestScheduled already exists - nothing to do';
GO

IF NOT EXISTS (
    SELECT 1
      FROM sys.key_constraints
     WHERE name = 'PK_TrainingRequestScheduled'
       AND parent_object_id = OBJECT_ID('core.TrainingRequestScheduled')
)
BEGIN
    ALTER TABLE core.TrainingRequestScheduled
        ADD CONSTRAINT PK_TrainingRequestScheduled
            PRIMARY KEY (TrainingRequestID, WorkshopID);
    PRINT 'added PK_TrainingRequestScheduled';
END
ELSE
    PRINT 'PK_TrainingRequestScheduled already exists - nothing to do';
GO
