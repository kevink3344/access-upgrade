-- =====================================================================
--  044 - School Cash: move payments that landed on the wrong session
--
--  Workshop names are not unique. Before the matcher read the session date
--  out of the vendor item name, an item whose name matched several sessions
--  was resolved to the newest one: allWorkshops orders StartDate DESC and
--  bestWorkshop kept the first strict improvement. Payments for the
--  September/October/December 2026 sessions were therefore applied to the
--  2027 sessions of the same name, and registrations were created there.
--
--  The matcher is fixed (apps/api/src/services/schoolcash.ts: parseItemDate,
--  the bestWorkshop date tie-break, canAutoResolve). This migration repairs
--  the rows that were applied before the fix, using the date the vendor put
--  in the item name:
--
--    import 212, rows 959-967   DPS          3005 -> 2995/2937/2957/2970
--    import 212, rows 1022-1023 Handwriting  2992 -> 2928
--    import 212, rows 1040-1047 Sensory      3025 -> 2967
--    import 375, rows 1365-1366 DPS          3005 -> 2970
--    import 212, row 958        BC           3023 -> 2961
--
--  Two moves land on a session where the same person already has a
--  registration: 767360 (Anna Lee Paschal) duplicates 766998 on 2928, and
--  767325 (Amy Shaw) duplicates 767267 on 2961. In both cases the payment
--  moves onto the existing registration and the duplicate is removed.
--
--  Every statement is guarded on the row still being where the old matcher
--  put it, so re-running is a no-op and a row already corrected by hand is
--  left alone. Apply to BOTH databases.
-- =====================================================================

SET NOCOUNT ON;
GO

-- sqlcmd defaults QUOTED_IDENTIFIER off, and a DELETE on core.Registration
-- then fails with "query processor could not produce a query plan".
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET NUMERIC_ROUNDABORT OFF;
GO

-- ---------------------------------------------------------------------
--  A. DPS, import 212, rows 959-967: 3005 -> the dated session
-- ---------------------------------------------------------------------
-- The item name says which session: "1/28/27" -> 2995, "10/1" -> 2937,
-- "10/29" -> 2957, "12/10" -> 2970.

DECLARE @dps TABLE (ScoRowID BIGINT, TargetWorkshopID INT);
INSERT INTO @dps (ScoRowID, TargetWorkshopID)
VALUES
    (959, 2995),
    (960, 2937), (961, 2937), (962, 2937), (963, 2937), (964, 2937),
    (965, 2957), (966, 2957),
    (967, 2970);

UPDATE reg
   SET reg.WorkshopID = m.TargetWorkshopID,
       reg.UpdatedAt  = SYSUTCDATETIME()
  FROM core.Registration reg
  JOIN core.ScoRow s ON s.MatchedRegistrationID = reg.RegistrationID
  JOIN @dps m ON m.ScoRowID = s.ScoRowID
 WHERE s.ScoImportID = 212
   AND reg.WorkshopID = 3005;

PRINT 'DPS 212: registrations moved to dated sessions: ' + CAST(@@ROWCOUNT AS NVARCHAR(10));
GO

-- ---------------------------------------------------------------------
--  B. DPS, import 375, rows 1365-1366: 3005 -> 2970 (12/10)
-- ---------------------------------------------------------------------

UPDATE reg
   SET reg.WorkshopID = 2970,
       reg.UpdatedAt  = SYSUTCDATETIME()
  FROM core.Registration reg
  JOIN core.ScoRow s ON s.MatchedRegistrationID = reg.RegistrationID
 WHERE s.ScoImportID = 375
   AND s.ScoRowID IN (1365, 1366)
   AND reg.WorkshopID = 3005;

PRINT 'DPS 375: registrations moved to 2970: ' + CAST(@@ROWCOUNT AS NVARCHAR(10));
GO

-- ---------------------------------------------------------------------
--  C. Handwriting, import 212, rows 1022-1023: 2992 -> 2928 (9/15/26)
-- ---------------------------------------------------------------------
-- Row 1022 (Anna Lee Paschal) already has a paid registration on 2928
-- (766998). Move the SchoolCash payment onto it, point the row there, and
-- remove the duplicate 767360. Row 1023 (Katherine Kalmbach) has no
-- registration on 2928, so its registration moves.

UPDATE reg
   SET reg.PaymentID       = 6724,
       reg.PaymentMethodID = 14,
       reg.PaidAmount      = 25,
       reg.PaidDate        = '2026-09-11',
       reg.UpdatedAt       = SYSUTCDATETIME()
  FROM core.Registration reg
 WHERE reg.RegistrationID = 766998
   AND reg.WorkshopID = 2928
   AND reg.PaymentID IS NULL
   AND EXISTS (
       SELECT 1 FROM core.ScoRow s
        WHERE s.ScoRowID = 1022
          AND s.MatchedRegistrationID = 767360
          AND s.AppliedPaymentID = 6724
   );

PRINT 'Handwriting: payment 6724 moved onto 766998: ' + CAST(@@ROWCOUNT AS NVARCHAR(10));
GO

-- The row must be repointed before 767360 can go: it is the only thing
-- holding the duplicate.
UPDATE s
   SET s.MatchedRegistrationID = 766998
  FROM core.ScoRow s
 WHERE s.ScoRowID = 1022
   AND s.MatchedRegistrationID = 767360;

PRINT 'Handwriting: row 1022 repointed to 766998: ' + CAST(@@ROWCOUNT AS NVARCHAR(10));
GO

DECLARE @rowRefs INT, @formRefs INT;
SELECT @rowRefs = COUNT(*) FROM core.ScoRow WHERE MatchedRegistrationID = 767360;
SELECT @formRefs = COUNT(*) FROM core.FormAnswer WHERE RegistrationID = 767360;
IF @rowRefs = 0 AND @formRefs = 0
BEGIN
    DELETE FROM core.Registration
     WHERE RegistrationID = 767360
       AND WorkshopID = 2992;
    PRINT 'Handwriting: duplicate registration 767360 removed: ' + CAST(@@ROWCOUNT AS NVARCHAR(10));
END
ELSE PRINT 'Handwriting: 767360 still referenced - not removed';
GO

-- Row 1023 (Katherine Kalmbach): no existing 2928 registration, so move it.
UPDATE reg
   SET reg.WorkshopID = 2928,
       reg.UpdatedAt  = SYSUTCDATETIME()
  FROM core.Registration reg
  JOIN core.ScoRow s ON s.MatchedRegistrationID = reg.RegistrationID
 WHERE s.ScoRowID = 1023
   AND reg.WorkshopID = 2992;

PRINT 'Handwriting: registration 767361 moved to 2928: ' + CAST(@@ROWCOUNT AS NVARCHAR(10));
GO

-- ---------------------------------------------------------------------
--  D. Sensory, import 212, rows 1040-1047: 3025 -> 2967 (2026-12-01)
-- ---------------------------------------------------------------------
-- The item name has no date; the 2026-12-01 session is the one these
-- October purchases were for. No participant already holds a 2967
-- registration.

UPDATE reg
   SET reg.WorkshopID = 2967,
       reg.UpdatedAt  = SYSUTCDATETIME()
  FROM core.Registration reg
  JOIN core.ScoRow s ON s.MatchedRegistrationID = reg.RegistrationID
 WHERE s.ScoImportID = 212
   AND s.ScoRowID BETWEEN 1040 AND 1047
   AND reg.WorkshopID = 3025;

PRINT 'Sensory: registrations moved to 2967: ' + CAST(@@ROWCOUNT AS NVARCHAR(10));
GO

-- ---------------------------------------------------------------------
--  E. BC, import 212, row 958: 3023 -> 2961 (11/10)
-- ---------------------------------------------------------------------
-- Amy Shaw already has a free registration on 2961 (767267, "TPC WCC, no
-- charge"). Move the payment onto it, point the row there, and remove the
-- duplicate 767325.

UPDATE reg
   SET reg.PaymentID       = 6689,
       reg.PaymentMethodID = 14,
       reg.PaidAmount      = 30,
       reg.PaidDate        = '2026-10-27',
       reg.UpdatedAt       = SYSUTCDATETIME()
  FROM core.Registration reg
 WHERE reg.RegistrationID = 767267
   AND reg.WorkshopID = 2961
   AND reg.PaymentID IS NULL
   AND EXISTS (
       SELECT 1 FROM core.ScoRow s
        WHERE s.ScoRowID = 958
          AND s.MatchedRegistrationID = 767325
          AND s.AppliedPaymentID = 6689
   );

PRINT 'BC: payment 6689 moved onto 767267: ' + CAST(@@ROWCOUNT AS NVARCHAR(10));
GO

UPDATE s
   SET s.MatchedRegistrationID = 767267
  FROM core.ScoRow s
 WHERE s.ScoRowID = 958
   AND s.MatchedRegistrationID = 767325;

PRINT 'BC: row 958 repointed to 767267: ' + CAST(@@ROWCOUNT AS NVARCHAR(10));
GO

DECLARE @rowRefsBC INT, @formRefsBC INT;
SELECT @rowRefsBC = COUNT(*) FROM core.ScoRow WHERE MatchedRegistrationID = 767325;
SELECT @formRefsBC = COUNT(*) FROM core.FormAnswer WHERE RegistrationID = 767325;
IF @rowRefsBC = 0 AND @formRefsBC = 0
BEGIN
    DELETE FROM core.Registration
     WHERE RegistrationID = 767325
       AND WorkshopID = 3023;
    PRINT 'BC: duplicate registration 767325 removed: ' + CAST(@@ROWCOUNT AS NVARCHAR(10));
END
ELSE PRINT 'BC: 767325 still referenced - not removed';
GO

-- ---------------------------------------------------------------------
--  F. Repoint the items that were resolved to the wrong session
-- ---------------------------------------------------------------------
-- An item is one vendor name, so a name covering several sessions cannot be
-- represented by one workshop. Point it at the session its rows now belong
-- to, so the resolution screen no longer shows the 2027 session. The rows
-- carry the truth and are what the review screen reads.

UPDATE i
   SET i.WorkshopID = 2995
  FROM core.ScoItem i
 WHERE i.ScoImportID = 212
   AND i.ScoItemID = 267
   AND i.WorkshopID = 3005;

UPDATE i
   SET i.WorkshopID = 2970
  FROM core.ScoItem i
 WHERE i.ScoImportID = 375
   AND i.ScoItemID = 526
   AND i.WorkshopID = 3005;

UPDATE i
   SET i.WorkshopID = 2928
  FROM core.ScoItem i
 WHERE i.ScoImportID = 212
   AND i.ScoItemID = 279
   AND i.WorkshopID = 2992;

UPDATE i
   SET i.WorkshopID = 2967
  FROM core.ScoItem i
 WHERE i.ScoImportID = 212
   AND i.ScoItemID = 290
   AND i.WorkshopID = 3025;

UPDATE i
   SET i.WorkshopID = 2961
  FROM core.ScoItem i
 WHERE i.ScoImportID = 212
   AND i.ScoItemID = 266
   AND i.WorkshopID = 3023;

PRINT 'ScoItem workshops repointed: ' + CAST(@@ROWCOUNT AS NVARCHAR(10));
GO

-- ---------------------------------------------------------------------
--  G. Import headers
-- ---------------------------------------------------------------------
-- MatchedCount / ReviewCount / IgnoredCount are derived from the rows and
-- are unchanged by a move; AppliedCount is already correct. The rows keep
-- AppliedPaymentID and MatchConfidence: the payment was real, only the
-- session was wrong. Nothing to update.
