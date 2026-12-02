-- =====================================================================
--  038 — Evaluation surveys
-- =====================================================================
--  Post-workshop evaluations: a staff screen for reading historical
--  results, and a public link for collecting new ones after a workshop
--  has concluded.
--
--  See docs/plans/evaluations.md
--
--  New responses deliberately do NOT reuse core.FormAnswer. That table is
--  keyed RegistrationID INT NOT NULL, and an evaluation is anonymous — no
--  registration exists and none should be created. Relaxing the column
--  would put anonymous rows in a table every registration export reads.
--
--  EvalQuestID is what makes new responses comparable with the 3,540
--  legacy rows in core.WorkshopEvalQuestion: a 2026 Teacher answer to
--  question 13 lands in the same analytical bucket as a 2013 one.
--
--  Idempotent: safe to run twice.
-- =====================================================================

SET NOCOUNT ON;
-- Filtered indexes (IX_EvaluationResponse_Dedupe) require QUOTED_IDENTIFIER ON.
-- sqlcmd defaults it OFF, so it has to be set explicitly here.
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET NUMERIC_ROUNDABORT OFF;
GO

IF OBJECT_ID('core.EvaluationResponse', 'U') IS NULL
BEGIN
    CREATE TABLE core.EvaluationResponse (
        EvaluationResponseID  BIGINT IDENTITY(1,1) NOT NULL
            CONSTRAINT PK_EvaluationResponse PRIMARY KEY,
        WorkshopID            INT NOT NULL
            CONSTRAINT FK_EvaluationResponse_Workshop
            REFERENCES core.Workshop(WorkshopID),
        -- The version the respondent actually saw. Null means the sheet was
        -- printed and transcribed rather than submitted online.
        FormTemplateVersionID INT NULL
            CONSTRAINT FK_EvaluationResponse_Version
            REFERENCES core.FormTemplateVersion(FormTemplateVersionID),
        -- The link the response came through, for attributing a campaign.
        RegistrationLinkID    INT NULL
            CONSTRAINT FK_EvaluationResponse_Link
            REFERENCES core.WorkshopRegistrationLink(RegistrationLinkID),
        -- Deliberately anonymous: no ParticipantID. Evaluations are collected
        -- without identifying the respondent, and the legacy data never did.
        SubmittedAt           DATETIME2(0) NOT NULL
            CONSTRAINT DF_EvaluationResponse_SubmittedAt DEFAULT SYSUTCDATETIME(),
        -- SHA2_256 of the client IP + the link slug, so the same respondent
        -- cannot submit twice without storing the address itself. Built with
        -- the hashIp() helper in routes/public.ts, which salts with
        -- JWT_SECRET.
        DedupeHash            CHAR(64) NULL
    );
    PRINT 'core.EvaluationResponse created';
END
ELSE PRINT 'core.EvaluationResponse already exists';
GO

-- Indexes are guarded separately from the table so a re-run after a partial
-- failure (the table created, an index not) completes rather than skipping.
IF OBJECT_ID('core.EvaluationResponse', 'U') IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM sys.indexes
                    WHERE name = 'IX_EvaluationResponse_Workshop'
                      AND object_id = OBJECT_ID('core.EvaluationResponse'))
BEGIN
    CREATE INDEX IX_EvaluationResponse_Workshop
        ON core.EvaluationResponse(WorkshopID);
    PRINT 'created IX_EvaluationResponse_Workshop';
END
GO

IF OBJECT_ID('core.EvaluationResponse', 'U') IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM sys.indexes
                    WHERE name = 'IX_EvaluationResponse_Dedupe'
                      AND object_id = OBJECT_ID('core.EvaluationResponse'))
BEGIN
    CREATE INDEX IX_EvaluationResponse_Dedupe
        ON core.EvaluationResponse(RegistrationLinkID, DedupeHash)
        WHERE DedupeHash IS NOT NULL;
    PRINT 'created IX_EvaluationResponse_Dedupe';
END
GO

IF OBJECT_ID('core.EvaluationResponseAnswer', 'U') IS NULL
BEGIN
    CREATE TABLE core.EvaluationResponseAnswer (
        EvaluationResponseAnswerID BIGINT IDENTITY(1,1) NOT NULL
            CONSTRAINT PK_EvaluationResponseAnswer PRIMARY KEY,
        EvaluationResponseID       BIGINT NOT NULL
            CONSTRAINT FK_ERA_Response
            REFERENCES core.EvaluationResponse(EvaluationResponseID),
        -- A rating answer names the legacy question it corresponds to; a
        -- free-text answer names the form question. Exactly one is set.
        EvalQuestID                INT NULL
            CONSTRAINT FK_ERA_Question
            REFERENCES core.EvalQuestion(EvalQuestID),
        FormQuestionID             INT NULL
            CONSTRAINT FK_ERA_FormQuestion
            REFERENCES core.FormQuestion(FormQuestionID),
        Rating                     TINYINT NULL,
        AnswerText                 NVARCHAR(MAX) NULL,
        CONSTRAINT CK_ERA_Target
            CHECK (EvalQuestID IS NOT NULL OR FormQuestionID IS NOT NULL),
        CONSTRAINT CK_ERA_Rating
            CHECK (Rating IS NULL OR Rating BETWEEN 1 AND 5)
    );
    PRINT 'core.EvaluationResponseAnswer created';
END
ELSE PRINT 'core.EvaluationResponseAnswer already exists';
GO

IF OBJECT_ID('core.EvaluationResponseAnswer', 'U') IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM sys.indexes
                    WHERE name = 'IX_ERA_Response'
                      AND object_id = OBJECT_ID('core.EvaluationResponseAnswer'))
BEGIN
    CREATE INDEX IX_ERA_Response
        ON core.EvaluationResponseAnswer(EvaluationResponseID);
    PRINT 'created IX_ERA_Response';
END
GO

-- Which legacy question a form question mirrors, so a seeded evaluation
-- form can be compared with the historical catalog.
IF COL_LENGTH('core.FormQuestion', 'EvalQuestID') IS NULL
BEGIN
    ALTER TABLE core.FormQuestion ADD EvalQuestID INT NULL
        CONSTRAINT FK_FormQuestion_EvalQuestion
        REFERENCES core.EvalQuestion(EvalQuestID);
    PRINT 'added core.FormQuestion.EvalQuestID';
END
ELSE PRINT 'core.FormQuestion.EvalQuestID already exists';
GO

-- Widen the form-kind vocabulary with 'evaluation'.
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_FormTemplate_Kind')
BEGIN
    ALTER TABLE core.FormTemplate DROP CONSTRAINT CK_FormTemplate_Kind;
    PRINT 'dropped CK_FormTemplate_Kind';
END
GO
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_FormTemplate_Kind')
BEGIN
    ALTER TABLE core.FormTemplate ADD CONSTRAINT CK_FormTemplate_Kind
        CHECK (Kind IN ('registration', 'trainingRequest', 'evaluation'));
    PRINT 'added CK_FormTemplate_Kind with evaluation';
END
GO

-- Widen the field-type vocabulary with 'rating' and 'scale'.
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_FormQuestion_FieldType')
BEGIN
    ALTER TABLE core.FormQuestion DROP CONSTRAINT CK_FormQuestion_FieldType;
    PRINT 'dropped CK_FormQuestion_FieldType';
END
GO
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_FormQuestion_FieldType')
BEGIN
    ALTER TABLE core.FormQuestion ADD CONSTRAINT CK_FormQuestion_FieldType
        CHECK (FieldType IN ('text', 'longtext', 'number', 'select', 'radio',
                             'checkbox', 'agency', 'session', 'rating', 'scale'));
    PRINT 'added CK_FormQuestion_FieldType with rating/scale';
END
GO
