-- =====================================================================
--  043 — Link a training request to a TPC Universal
-- =====================================================================
--  Staff asked to be able to link a Workshop OR a TPC Universal to a
--  training request. The existing core.TrainingRequestScheduled table
--  cannot carry a TPC Universal: its WorkshopID has a foreign key to
--  core.Workshop(WorkshopID), and a TPC Universal is a row in
--  core.TrainingRequest, not a workshop.
--
--  So the TPC link gets its own table, keyed on the pair
--  (TrainingRequestID, TpcRequestID). Both columns point at
--  core.TrainingRequest. The two tables are read together by the
--  Scheduled workshops tab; the list's Stage pill counts both.
--
--  Idempotent: safe to run twice.
-- =====================================================================

SET NOCOUNT ON;
GO

IF OBJECT_ID('core.TrainingRequestTpcLink', 'U') IS NULL
BEGIN
    CREATE TABLE core.TrainingRequestTpcLink (
        TrainingRequestID INT          NOT NULL
            CONSTRAINT FK_TRTpcLink_Request
            REFERENCES core.TrainingRequest(TrainingRequestID),
        TpcRequestID      INT          NOT NULL
            CONSTRAINT FK_TRTpcLink_Tpc
            REFERENCES core.TrainingRequest(TrainingRequestID),
        ScheduledOn       DATETIME2(0) NULL,
        CONSTRAINT PK_TrainingRequestTpcLink
            PRIMARY KEY (TrainingRequestID, TpcRequestID)
    );
    PRINT 'created core.TrainingRequestTpcLink';
END
ELSE
    PRINT 'core.TrainingRequestTpcLink already exists - nothing to do';
GO
