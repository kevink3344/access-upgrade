-- =====================================================================
--  041 - Form Designer: editable intro text
--
--  A standalone form (a training request or a Teacher Parent Consultant
--  request) shows a short sentence under its heading, e.g. "Ask your Project
--  Enlightenment Teacher Parent Consultant for a Universals training or a
--  Facilitated Discussion." It was hard-coded per form kind, so staff could
--  not adjust the wording.
--
--  IntroText holds that sentence as rich text — the same small HTML subset as
--  FormQuestion.HelpText (migration 034) — sanitised again when it is rendered
--  on the public page. NULL means "use the built-in sentence for this kind".
--
--  Guarded and safe to re-run. Apply to BOTH databases.
-- =====================================================================

SET NOCOUNT ON;
GO

IF COL_LENGTH('core.FormTemplate', 'IntroText') IS NULL
BEGIN
    ALTER TABLE core.FormTemplate ADD IntroText NVARCHAR(MAX) NULL;
    PRINT 'added core.FormTemplate.IntroText';
END
ELSE
    PRINT 'core.FormTemplate.IntroText already exists - nothing to do';
GO

PRINT '041 complete';
GO
