-- =====================================================================
--  040 - Form Designer: room for long question text
--
--  The Teacher Parent Consultant form (039) asks questions whose wording is
--  fixed by the paper form and runs to several sentences: the CEU agreement,
--  the CEU roster reminder and the Facilitated Discussion follow-up are 245,
--  256 and 333 characters. FormQuestion.Label was NVARCHAR(200), so seeding
--  the template failed with a TDS "invalid data length" error before any
--  question was written.
--
--  The same ceiling applied to the fields that echo the question's text:
--
--    FormQuestion.Label            200 -> 500
--    FormQuestion.Placeholder      100 -> 500
--    FormQuestion.BranchOptionValue 100 -> 500
--    FormQuestion.OptionsJson      NVARCHAR(MAX) already; the API now allows
--                                  longer option strings, which fit as-is.
--
--  Widening a column is safe for existing rows and does not touch data.
--  Guarded and safe to re-run. Apply to BOTH databases.
-- =====================================================================

SET NOCOUNT ON;
GO

IF EXISTS (
    SELECT 1 FROM sys.columns
     WHERE object_id = OBJECT_ID('core.FormQuestion')
       AND name = 'Label'
       AND max_length < 1000
)
BEGIN
    ALTER TABLE core.FormQuestion ALTER COLUMN Label NVARCHAR(500) NOT NULL;
    PRINT 'widened core.FormQuestion.Label to NVARCHAR(500)';
END
ELSE
    PRINT 'core.FormQuestion.Label already wide enough - nothing to do';
GO

IF EXISTS (
    SELECT 1 FROM sys.columns
     WHERE object_id = OBJECT_ID('core.FormQuestion')
       AND name = 'Placeholder'
       AND max_length < 1000
)
BEGIN
    ALTER TABLE core.FormQuestion ALTER COLUMN Placeholder NVARCHAR(500) NULL;
    PRINT 'widened core.FormQuestion.Placeholder to NVARCHAR(500)';
END
GO

IF EXISTS (
    SELECT 1 FROM sys.columns
     WHERE object_id = OBJECT_ID('core.FormQuestion')
       AND name = 'BranchOptionValue'
       AND max_length < 1000
)
BEGIN
    ALTER TABLE core.FormQuestion ALTER COLUMN BranchOptionValue NVARCHAR(500) NULL;
    PRINT 'widened core.FormQuestion.BranchOptionValue to NVARCHAR(500)';
END
GO

PRINT '040 complete';
GO
