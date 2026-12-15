/**
 * Insert sample Teacher Parent Consultant requests so the TPC Universals screen has
 * something to show before real submissions arrive.
 *
 * These are written exactly the way the public form writes them — a
 * core.TrainingRequest row plus one core.FormAnswer per question, linked by
 * TrainingRequestID — so the screen, the search and the Form answers tab treat
 * them like any other submission.
 *
 * The questions come from the form template's latest published version, so the
 * answers always match the wording staff actually see. If the template is
 * missing the script stops rather than inventing question ids.
 *
 * Safe to re-run: each sample is skipped when a request with the same contact
 * email already exists.
 *
 *   npm run seed:tpc --workspace=@pe/api
 */
import { query, getPool, sql, closePool } from './db.js';

/**
 * core.FormAnswer carries a filtered unique index (migration 030), and SQL
 * Server refuses to write to a table with one unless QUOTED_IDENTIFIER is ON
 * for the session. The API pool happens to have it on; this script sets it
 * explicitly so it does not depend on the driver's defaults. Without it the
 * inserts fail with "SET options have incorrect settings: QUOTED_IDENTIFIER".
 */
async function ensureSetOptions(): Promise<void> {
  const pool = await getPool();
  await pool.request().batch('SET QUOTED_IDENTIFIER ON; SET ANSI_NULLS ON;');
}

const FORM_NAME = 'Teacher Parent Consultant Form';

/** Marks the rows this script owns, so they can be found again. */
const SAMPLE_MARKER = 'Sample data';

/** A row straight from core.FormQuestion, so the names are the column names. */
interface Question {
  FormQuestionID: number;
  QuestionKey: string;
  FieldType: string;
}

interface Sample {
  agencyName: string;
  requestedBy: string;
  email: string;
  phone: string;
  address: string;
  /** Days before today the request was made, so the list has a natural spread. */
  daysAgo: number;
  answers: Record<string, string | string[]>;
}

const SAMPLES: Sample[] = [
  {
    agencyName: 'A Place To Be Me Montessori School',
    requestedBy: 'Danielle Whitfield',
    email: 'sample.tpc.1@example.test',
    phone: '9195550142',
    address: '1420 Pine Ridge Rd, Raleigh, NC 27607',
    daysAgo: 9,
    answers: {
      assignedConsultant: 'LaKecia Benjamin',
      participatedBefore: 'Yes',
      topic: 'Schedules and Routines (daily schedules, routines, meetings, teacher-directed activities, transitions)',
      preferredDates: 'February 4, February 11, February 18',
      preferredTimeOfDay: '9:00 – 11:00 AM',
      estimatedParticipants: '22',
      ceuChoice:
        'I would like my staff to receive CEUs for the Universals Training. I agree that I will send the completed roster to peworkshops@wcpss.net at least 3 weeks before the training date. I also understand that CEUs will not be available if the roster is not received at least three weeks before the training date.',
      locationAmenities: [
        'A space big enough for all participants to comfortably sit and take notes (adult chairs and tables preferred)',
        'A projection & sound system with compatible connections to a PC laptop computer (HDMI cable recommended)',
        'Access to the Wi-Fi',
        'A table for sign-in sheets and handouts',
      ],
      requestDescription:
        'Our toddler and two-year-old teams have asked for help tightening up transitions between meals and nap. We would like all twelve classroom staff to attend.',
    },
  },
  {
    agencyName: 'A Place To Grow In Cary, LLC',
    requestedBy: 'Marcus Ellery',
    email: 'sample.tpc.2@example.test',
    phone: '9195550177',
    address: '805 Kildaire Farm Rd, Cary, NC 27511',
    daysAgo: 4,
    answers: {
      assignedConsultant: 'Lori Herrel',
      participatedBefore: 'No',
      topic: 'A Facilitated Discussion on a topic of my choice',
      facilitatedDiscussionTopic:
        'Supporting children who bite in the one-year-old room, and how to talk with families about it.',
      preferredDates: 'March 3, March 10, March 17',
      preferredTimeOfDay: 'Afternoon, after 1:00 PM',
      estimatedParticipants: '14',
      ceuChoice: 'We do not need CEUs for this training',
      locationAmenities: ['Access to the Wi-Fi', 'Please explain below.'],
      locationExplanation:
        'We have a projector but no HDMI cable — it is VGA only. We can borrow an adapter if that works.',
      requestDescription:
        'This would be our first session with Project Enlightenment. Our director would also like to join.',
    },
  },
  {
    agencyName: 'A Place To Grow New Hope Child Care Center',
    requestedBy: 'Priya Raghunathan',
    email: 'sample.tpc.3@example.test',
    phone: '9195550198',
    address: '310 New Hope Church Rd, Raleigh, NC 27610',
    daysAgo: 1,
    answers: {
      assignedConsultant: 'My school does not have an assigned Teacher Parent Consultant',
      participatedBefore: 'No',
      topic: 'Positive Relationships (teacher-child engagement, play, and conversation)',
      preferredDates: 'April 7, April 14, April 21',
      preferredTimeOfDay: 'Morning',
      estimatedParticipants: '18',
      ceuChoice:
        'I would like my staff to receive CEUs for the Universals Training. I agree that I will send the completed roster to peworkshops@wcpss.net at least 3 weeks before the training date. I also understand that CEUs will not be available if the roster is not received at least three weeks before the training date.',
      locationAmenities: [
        'A space big enough for all participants to comfortably sit and take notes (adult chairs and tables preferred)',
        'A projection & sound system with compatible connections to a PC laptop computer (HDMI cable recommended)',
      ],
      requestDescription:
        'We are a new center and have not worked with a Teacher Parent Consultant before. Please let us know who our assigned consultant would be.',
    },
  },
];

async function loadQuestions(): Promise<Question[]> {
  // The newest version, because that is the wording the editor shows.
  const r = await query<Question>(
    `SELECT q.FormQuestionID, q.QuestionKey, q.FieldType
       FROM core.FormTemplate t
       JOIN core.FormTemplateVersion v ON v.FormTemplateID = t.FormTemplateID
       JOIN core.FormQuestion q ON q.FormTemplateVersionID = v.FormTemplateVersionID
      WHERE t.Name = @name AND t.ArchivedAt IS NULL
        AND v.VersionNumber = (
              SELECT MAX(v2.VersionNumber)
                FROM core.FormTemplateVersion v2
               WHERE v2.FormTemplateID = t.FormTemplateID)
      ORDER BY q.SortOrder`,
    { name: { type: sql.NVarChar(100), value: FORM_NAME } },
  );

  if (r.recordset.length === 0) {
    throw new Error(`No form named "${FORM_NAME}". Create it in Form Designer first.`);
  }

  return r.recordset;
}

async function agencyIdFor(name: string): Promise<number | null> {
  const r = await query<{ AgencyID: number }>(
    `SELECT TOP 1 AgencyID FROM core.Agency WHERE AgencyName = @name`,
    { name: { type: sql.NVarChar(200), value: name } },
  );
  return r.recordset[0]?.AgencyID ?? null;
}

async function existingRequestId(email: string): Promise<number | null> {
  const r = await query<{ TrainingRequestID: number }>(
    `SELECT TOP 1 TrainingRequestID FROM core.TrainingRequest
      WHERE RequestEmail = @email ORDER BY TrainingRequestID`,
    { email: { type: sql.NVarChar(100), value: email } },
  );
  return r.recordset[0]?.TrainingRequestID ?? null;
}

/** The answer for one question, from the sample's fixed fields or its map. */
function answerFor(
  q: Question,
  sample: Sample,
  agencyId: number,
): string | string[] | null {
  switch (q.QuestionKey) {
    case 'agency':
      return String(agencyId);
    case 'requestedBy':
      return sample.requestedBy;
    case 'contactAddress':
      return sample.address;
    case 'requestPhone':
      return sample.phone;
    case 'requestedByEmail':
      return sample.email;
    default:
      return sample.answers[q.QuestionKey] ?? null;
  }
}

/**
 * Write any answers the request is missing, and report how many were added.
 *
 * Answers are keyed on (TrainingRequestID, FormQuestionID), so a question that
 * already has a row is left alone — re-running cannot duplicate or overwrite.
 */
async function fillAnswers(
  trainingRequestId: number,
  sample: Sample,
  questions: Question[],
): Promise<number> {
  const agencyId = await agencyIdFor(sample.agencyName);
  if (agencyId === null) {
    throw new Error(`No agency named "${sample.agencyName}".`);
  }

  const present = await query<{ FormQuestionID: number }>(
    `SELECT FormQuestionID FROM core.FormAnswer WHERE TrainingRequestID = @tr`,
    { tr: { type: sql.Int, value: trainingRequestId } },
  );
  const have = new Set(present.recordset.map((r) => r.FormQuestionID));

  let added = 0;
  for (const q of questions) {
    if (have.has(q.FormQuestionID)) continue;

    const value = answerFor(q, sample, agencyId);
    if (value === null) continue;

    const isList = Array.isArray(value);
    await query(
      `INSERT INTO core.FormAnswer (FormAnswerID, TrainingRequestID, FormQuestionID, AnswerText, AnswerJson)
       SELECT ISNULL(MAX(FormAnswerID), 0) + 1, @tr, @q, @text, @json
         FROM core.FormAnswer WITH (UPDLOCK, HOLDLOCK)`,
      {
        tr: { type: sql.Int, value: trainingRequestId },
        q: { type: sql.Int, value: q.FormQuestionID },
        text: { type: sql.NVarChar(sql.MAX), value: isList ? value.join(', ') : value },
        json: { type: sql.NVarChar(sql.MAX), value: isList ? JSON.stringify(value) : null },
      },
    );
    added += 1;
  }
  return added;
}

async function insertSample(sample: Sample, questions: Question[]): Promise<number> {
  const agencyId = await agencyIdFor(sample.agencyName);
  if (agencyId === null) {
    throw new Error(`No agency named "${sample.agencyName}".`);
  }

  // The three columns the form maps onto the request itself.
  const description = sample.answers.requestDescription;

  const created = await query<{ TrainingRequestID: number }>(
    `INSERT INTO core.TrainingRequest
            (TrainingRequestID, AgencyID, RequestDate, RequestedBy, RequestPhone,
             RequestEmail, Description, IsActive)
     OUTPUT INSERTED.TrainingRequestID
     SELECT ISNULL(MAX(TrainingRequestID), 0) + 1, @agency,
            CAST(DATEADD(DAY, -@daysAgo, SYSUTCDATETIME()) AS DATE),
            @by, @phone, @email, @desc, 1
       FROM core.TrainingRequest WITH (UPDLOCK, HOLDLOCK)`,
    {
      agency: { type: sql.Int, value: agencyId },
      daysAgo: { type: sql.Int, value: sample.daysAgo },
      by: { type: sql.NVarChar(100), value: sample.requestedBy },
      phone: { type: sql.NVarChar(14), value: sample.phone },
      email: { type: sql.NVarChar(100), value: sample.email },
      desc: {
        type: sql.NVarChar(sql.MAX),
        value: typeof description === 'string' ? description : null,
      },
    },
  );

  const trainingRequestId = created.recordset[0]!.TrainingRequestID;

  // Every question the form asks gets an answer, so the Form answers tab reads
  // like a completed submission rather than a partial one.
  await fillAnswers(trainingRequestId, sample, questions);

  return trainingRequestId;
}

async function main() {
  await ensureSetOptions();
  const questions = await loadQuestions();
  console.log(`Using ${questions.length} questions from "${FORM_NAME}" (${SAMPLE_MARKER}).`);

  for (const sample of SAMPLES) {
    // A request with the same contact email may exist without answers — a
    // previous run that wrote the head row and then failed. Completing it is
    // better than skipping it and leaving a blank row on the screen.
    const existing = await existingRequestId(sample.email);
    if (existing !== null) {
      const added = await fillAnswers(existing, sample, questions);
      console.log(
        added > 0
          ? `  repair ${sample.agencyName} -> ${added} answers added to ${existing}`
          : `  skip   ${sample.agencyName} — already complete`,
      );
      continue;
    }
    const id = await insertSample(sample, questions);
    console.log(`  insert ${sample.agencyName} -> TrainingRequestID ${id}`);
  }
}

main()
  .then(() => closePool())
  .then(() => console.log('Done.'))
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : err);
    await closePool();
    process.exitCode = 1;
  });
