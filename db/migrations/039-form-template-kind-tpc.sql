-- =====================================================================
--  039 - Form Designer: Teacher Parent Consultant form kind
--
--  The TPC Universals stores its submissions in core.TrainingRequest, exactly as
--  the training request form does (migration 023/030), but it is listed on
--  its own screen. core.FormTemplate.Kind is what tells the two apart, so it
--  gains a third value: 'tpcRequest'.
--
--  No table changes: a TPC submission is a core.TrainingRequest row plus one
--  core.FormAnswer per question, both of which already exist.
--
--  Guarded and safe to re-run. Apply to BOTH databases.
-- =====================================================================

SET NOCOUNT ON;
GO

-- The CHECK constraint must be dropped before it can be widened, and
-- re-added in a separate batch so the new definition compiles.
IF EXISTS (
    SELECT 1 FROM sys.check_constraints
     WHERE name = 'CK_FormTemplate_Kind'
       AND parent_object_id = OBJECT_ID('core.FormTemplate')
)
BEGIN
    ALTER TABLE core.FormTemplate DROP CONSTRAINT CK_FormTemplate_Kind;
    PRINT 'dropped CK_FormTemplate_Kind';
END
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.check_constraints
     WHERE name = 'CK_FormTemplate_Kind'
       AND parent_object_id = OBJECT_ID('core.FormTemplate')
)
BEGIN
    ALTER TABLE core.FormTemplate
        ADD CONSTRAINT CK_FormTemplate_Kind
        CHECK (Kind IN ('registration', 'trainingRequest', 'tpcRequest', 'evaluation'));

    PRINT 'added CK_FormTemplate_Kind with tpcRequest';
END
ELSE
    PRINT 'CK_FormTemplate_Kind already widened - nothing to do';
GO

PRINT '039 complete';
GO
