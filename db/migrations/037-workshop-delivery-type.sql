-- =====================================================================
--  037 — How a workshop is delivered
-- =====================================================================
--  Staff asked for a Workshop type on a workshop: In person, Virtual or
--  Off-site. Optional — the 2,600 migrated workshops have no value, and
--  staff are not forced to pick one.
--
--  Stored as constrained text rather than a lookup table because the
--  vocabulary is fixed and small (three values) and the CHECK documents it
--  in one place, the same approach as core.FormTemplate.Kind.
--
--  Deliberately NOT reusing TorP / VorIP. The migration plan assumed those
--  were booleans ("convert to BIT; confirm no values other than 0/1"), but
--  they turned out to hold 12 and 17 distinct values, range 0-14, and
--  nothing has ever established what the remaining 0-2 codes mean. See
--  docs/plans/workshop-type.md section 2.
--
--  Idempotent: safe to run twice.
-- =====================================================================

SET NOCOUNT ON;
GO

IF COL_LENGTH('core.Workshop', 'DeliveryType') IS NULL
BEGIN
    ALTER TABLE core.Workshop
        ADD DeliveryType NVARCHAR(10) NULL;
    PRINT 'added core.Workshop.DeliveryType';
END
ELSE
    PRINT 'core.Workshop.DeliveryType already exists - nothing to do';
GO

IF NOT EXISTS (
    SELECT 1
      FROM sys.check_constraints
     WHERE name = 'CK_Workshop_DeliveryType'
       AND parent_object_id = OBJECT_ID('core.Workshop')
)
BEGIN
    ALTER TABLE core.Workshop
        ADD CONSTRAINT CK_Workshop_DeliveryType
        CHECK (DeliveryType IS NULL OR DeliveryType IN ('inPerson', 'virtual', 'offSite'));
    PRINT 'added CK_Workshop_DeliveryType';
END
ELSE
    PRINT 'CK_Workshop_DeliveryType already exists - nothing to do';
GO
