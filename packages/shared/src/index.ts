/**
 * Shared types between the API and the web app.
 * Kept deliberately small for now — grows as endpoints are added.
 */

export {
  sanitizeHelpHtml,
  isHelpHtmlEmpty,
  helpHtmlToText,
} from './help-text';

export type UserRole = 'SUPER_ADMIN' | 'ADMIN' | 'MANAGER' | 'EDITOR' | 'VIEWER';

export interface AuthUser {
  userId: number;
  email: string;
  displayName: string;
  role: UserRole;
  isActive: boolean;
  /** Opt out of notification emails; the in-app bell is unaffected. */
  receivesAdminEmail: boolean;
  lastLoginAt: string | null;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface LoginResponse {
  token: string;
  expiresAt: string;
  user: AuthUser;
  /** True when the user asked to stay signed in across browser restarts. */
  rememberMe: boolean;
}

/** Dashboard summary â€” real counts from the migrated database. */
export interface DashboardSummary {
  schoolYear: {
    id: number;
    name: string;
  } | null;
  counts: {
    workshops: number;
    participants: number;
    registrations: number;
    agencies: number;
  };
  currentYear: {
    workshops: number;
    registrations: number;
    participants: number;
    revenue: number;
  };
  /** Calendar-year history behind the stat cards — always 12 points, Jan to Dec. */
  monthly: {
    year: number;
    workshops: number[];
    registrations: number[];
    revenue: number[];
  };
  /**
   * The same history for the current school year (July to June), keyed by
   * calendar month so the sparkline can label each point. The card totals are
   * school-year figures, so this is the line that adds up to them.
   */
  schoolYearMonthly: {
    workshops: number[];
    registrations: number[];
    revenue: number[];
  };
  upcomingWorkshops: UpcomingWorkshop[];
  trainingRequests: {
    /** Every request on file, active or not. */
    total: number;
    active: number;
    /** The most recent calendar year that has any requests — legacy data. */
    latestYear: number | null;
    /** Requests per month across `latestYear`, January first. */
    monthly: number[];
  };
  recentActivity: ActivityItem[];
}

export interface UpcomingWorkshop {
  workshopId: number;
  workshopName: string | null;
  workshopCode: string | null;
  startDate: string | null;
  endDate: string | null;
  registered: number;
  capacity: number | null;
  isClosed: boolean;
  isCancelled: boolean;
}

export interface ActivityItem {
  at: string;
  kind: 'registration' | 'payment' | 'workshop';
  description: string;
  /** Present for registration events â€” links to the record. */
  registrationId?: number;
  isCancelled?: boolean;
}

export interface ApiError {
  error: string;
  message: string;
  details?: { path: string; message: string }[];
}

/* ------------------------------------------------------------------ */
/*  Workshops                                                          */
/* ------------------------------------------------------------------ */

/**
 * How a workshop is delivered. Optional everywhere: the migrated workshops
 * have no value, and staff are not forced to pick one.
 *
 * Stored under these names in `core.Workshop.DeliveryType` (migration 037).
 * Deliberately not reusing the legacy `TorP`/`VorIP` columns, whose meaning
 * was never established — see docs/plans/workshop-type.md.
 */
export type WorkshopDeliveryType = 'inPerson' | 'virtual' | 'offSite';

export interface WorkshopRow {
  workshopId: number;
  workshopCode: string | null;
  workshopName: string | null;
  startDate: string | null;
  endDate: string | null;
  schoolYear: string | null;
  categoryCode: string | null;
  deliveryType: WorkshopDeliveryType | null;
  registered: number;
  capacity: number | null;
  isClosed: boolean;
  isCancelled: boolean;
  /** The workshop's agency, when one is set — used by the link picker. */
  agencyName: string | null;
}

export interface WorkshopListResponse {
  data: WorkshopRow[];
  page: number;
  pageSize: number;
  total: number;
}

/** One workshop placed on the calendar, keyed on its StartDate. */
export interface WorkshopCalendarEntry {
  workshopId: number;
  workshopCode: string | null;
  workshopName: string | null;
  /** YYYY-MM-DD â€” the workshop's StartDate. */
  date: string;
  endDate: string | null;
  deliveryType: WorkshopDeliveryType | null;
  registered: number;
  capacity: number | null;
  isClosed: boolean;
  isCancelled: boolean;
}

export interface WorkshopCalendarResponse {
  data: WorkshopCalendarEntry[];
  /** Matching workshops with no StartDate â€” they cannot be placed on a calendar. */
  undated: number;
}

/**
 * The workshop calendar as a subscribable iCalendar feed.
 *
 * `url` is the current subscription link, returned on every read: the token
 * is stored sealed (AES-256-GCM) alongside its hash, so the settings screen
 * can show it at any time. It is null when no link exists, or when the link
 * predates migration 033 and only its hash survives.
 */
export interface CalendarFeedState {
  enabled: boolean;
  /** True once a link has been issued, even if the feed is currently off. */
  hasLink: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
  url?: string | null;
}

/** A presenter assigned to a workshop (Presenters tab). */
export interface WorkshopPresenterRow {
  workshopPresenterId: number;
  presenterStaffId: number;
  name: string;
  agencyName: string | null;
  isRetired: boolean;
}

/** A session on a workshop (Sessions tab). */
export interface WorkshopSessionRow {
  WorkshopSessionID: number;
  SessionDate: string | null;
  /** HH:mm, or null for a legacy session with no time recorded. */
  StartTime: string | null;
  EndTime: string | null;
  /** The session's own capacity, or null when it inherits the workshop's. */
  MaxEnrollment: number | null;
  MinEnrollment: number | null;
  Notes: string | null;
  /** Capacity after the workshop fallback â€” computed server-side. */
  EffectiveCapacity: number | null;
  /** True when EffectiveCapacity came from the workshop, not the session. */
  CapacityInherited: boolean;
  /** The workshop's non-cancelled registration count, repeated per row. */
  WorkshopRegistered: number;
  RegAttend: number | null;
  ESchoolAttend: number | null;
}

/** Writable session fields â€” camelCase, matches the API contract. */
export interface WorkshopSessionWrite {
  sessionDate: string;
  startTime?: string | null;
  endTime?: string | null;
  maxEnrollment?: number | null;
  minEnrollment?: number | null;
  notes?: string | null;
}

/** Body for the "add several sessions" helper. */
export interface WorkshopSessionBulkWrite {
  sessionDate: string;
  /** HH:mm of the first session. */
  startTime: string;
  /** How many back-to-back sessions to create. Capped at 12 server-side. */
  count: number;
  durationMinutes: number;
  maxEnrollment?: number | null;
}

export interface WorkshopSessionBulkResult {
  created: Array<{ workshopSessionId: number; startTime: string; endTime: string }>;
}

/** One person on a session's attendance checklist. */
export interface AttendanceRow {
  participantId: number;
  name: string | null;
  email: string | null;
  agencyName: string | null;
  /** null means unmarked â€” distinct from false, which is never stored. */
  attended: boolean | null;
  isLate: boolean;
}

/** A single row on the workshop Registrants tab. */
export interface WorkshopRegistrant {
  RegistrationID: number;
  ParticipantID: number;
  ParticipantName: string | null;
  Email: string | null;
  AgencyName: string | null;
  RegistrationDate: string | null;
  PaidAmount: number | null;
  IsCancelled: boolean;
  Attended: boolean;
  Source: string;
}

export interface WorkshopRegistrantsResponse {
  data: WorkshopRegistrant[];
  page: number;
  pageSize: number;
  total: number;
  /** Workshop-wide totals, independent of the current search filter. */
  counts: {
    active: number;
    cancelled: number;
    attended: number;
    all: number;
  };
}

/** Raw detail row â€” column names as returned by SQL. */
export interface WorkshopDetail {
  WorkshopID: number;
  WorkshopNameID: number | null;
  EvalTypeID: number | null;
  ComponentID: number | null;
  CategoryID: number | null;
  /** How the workshop is delivered; null when staff have not set one. */
  DeliveryType: WorkshopDeliveryType | null;
  AgencyID: number | null;
  SchoolYearID: number | null;
  WorkshopCode: string | null;
  StartDate: string | null;
  EndDate: string | null;
  StartTime: string | null;
  EndTime: string | null;
  MaxEnrollment: number | null;
  MinEnrollment: number | null;
  Room: number | null;
  Cost1: number | null;
  Cost2: number | null;
  ConsultFee: number | null;
  CreditPossible: string | null;
  SessionCount: number | null;
  SessionHours: number | null;
  SessionCeus: number | null;
  IsBrochure: boolean;
  IsFolder: boolean;
  IsLabel: boolean;
  IsClosed: boolean;
  IsCancelled: boolean;
  IsContracted: boolean;
  IsStaffDev: boolean;
  IsRegistrationOpen: boolean;
  Notes: string | null;
  SpecialNotes: string | null;
  WorkshopName: string | null;
  ShortName: string | null;
  SchoolYear: string | null;
  CategoryCode: string | null;
  AgencyName: string | null;
  Registered: number;
  /** Cancelled registrations, excluded from `Registered`. */
  CancelledCount: number;
  /** `Registered + CancelledCount` â€” every registration on the workshop. */
  RegistrationCount: number;
  AttendedCount: number;
}

/** Writable fields â€” camelCase, matches the API contract. */
export interface WorkshopWrite {
  workshopNameId?: number | null;
  evalTypeId?: number | null;
  componentId?: number | null;
  categoryId?: number | null;
  deliveryType?: WorkshopDeliveryType | null;
  agencyId?: number | null;
  schoolYearId?: number | null;
  workshopCode?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  startTime?: string | null;
  endTime?: string | null;
  maxEnrollment?: number | null;
  minEnrollment?: number | null;
  room?: number | null;
  cost1?: number | null;
  cost2?: number | null;
  consultFee?: number | null;
  creditPossible?: string | null;
  sessionCount?: number | null;
  sessionHours?: number | null;
  sessionCeus?: number | null;
  isBrochure?: boolean;
  isFolder?: boolean;
  isLabel?: boolean;
  isClosed?: boolean;
  isCancelled?: boolean;
  isContracted?: boolean;
  isStaffDev?: boolean;
  isRegistrationOpen?: boolean;
  notes?: string | null;
  specialNotes?: string | null;
}

/* ------------------------------------------------------------------ */
/*  Credit slips                                                       */
/* ------------------------------------------------------------------ */

/** One row on the Credit slips list. */
export interface CreditSlipRow {
  CreditSlipID: number;
  CreditSlipsCategoryID: number | null;
  CreditSlipsCategory: string | null;
  ParticipantID: number | null;
  ParticipantName: string | null;
  ParticipantEmail: string | null;
  WorkshopID: number | null;
  WorkshopName: string | null;
  DateIssued: string | null;
  /** Non-null means the slip has been redeemed. */
  DateUsed: string | null;
  /** The redeemer, which may differ from ParticipantID when transferred. */
  UsedParticipantID: number | null;
  UsedParticipantName: string | null;
  UsedWorkshopID: number | null;
  Amount: number | null;
  TrackingYear: number | null;
  Email: boolean;
}

export interface CreditSlipListResponse {
  data: CreditSlipRow[];
  page: number;
  pageSize: number;
  total: number;
  counts: {
    all: number;
    unused: number;
    used: number;
    /** Amount still outstanding, i.e. the sum of unused slips. */
    totalAmount: number;
  };
}

/** Full slip, as returned by GET /api/credit-slips/:id. */
export interface CreditSlipDetail extends CreditSlipRow {
  WorkshopCode: string | null;
  UsedWorkshopCode: string | null;
  UsedWorkshopName: string | null;
}

/** Writable fields â€” camelCase, matches the API contract. */
export interface CreditSlipWrite {
  categoryId?: number | null;
  participantId?: number | null;
  workshopId?: number | null;
  dateIssued?: string | null;
  amount?: number | null;
  trackingYear?: number | null;
  email?: boolean;
}

export interface CreditSlipRedeem {
  usedParticipantId?: number | null;
  usedWorkshopId?: number | null;
  dateUsed?: string | null;
}

export interface LookupOption {
  id: number;
  label: string;
}

/** School years carry their bounds so the calendar can open on the current one. */
export interface SchoolYearOption extends LookupOption {
  isPastYear: boolean;
  beginDate: string | null;
  endDate: string | null;
}

/* ------------------------------------------------------------------ */
/*  Registrations                                                      */
/* ------------------------------------------------------------------ */

export interface RegistrationRow {
  RegistrationID: number;
  ParticipantID: number;
  WorkshopID: number | null;
  ParticipantName: string | null;
  Email: string | null;
  WorkshopName: string | null;
  WorkshopCode: string | null;
  StartDate: string | null;
  PaidAmount: number | null;
  RegistrationDate: string | null;
  IsCancelled: boolean;
  Attended: boolean;
  Source: 'Manual' | 'Web' | 'ESchools';
}

export interface RegistrationListResponse {
  data: RegistrationRow[];
  page: number;
  pageSize: number;
  total: number;
}

export interface RegistrationDetail extends RegistrationRow {
  CreditTypeID: number | null;
  PaymentMethodID: number | null;
  PayeeID: number | null;
  PaymentID: number | null;
  TicketCount: number | null;
  IsScholarship: boolean;
  EmailConfirmation: boolean;
  ReceiptNumber: number | null;
  CheckNumber: number | null;
  CheckTotal: number | null;
  PaidDate: string | null;
  Notes: string | null;
}

export interface RegistrationWrite {
  participantId?: number;
  workshopId?: number | null;
  creditTypeId?: number | null;
  paymentMethodId?: number | null;
  payeeId?: number | null;
  paymentId?: number | null;
  paidAmount?: number | null;
  ticketCount?: number | null;
  isScholarship?: boolean;
  registrationDate?: string | null;
  isCancelled?: boolean;
  attended?: boolean;
  emailConfirmation?: boolean;
  receiptNumber?: number | null;
  checkNumber?: number | null;
  checkTotal?: number | null;
  paidDate?: string | null;
  notes?: string | null;
}

/* ------------------------------------------------------------------ */
/*  Participants                                                       */
/* ------------------------------------------------------------------ */

export interface ParticipantRow {
  participantId: number;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  agencyName: string | null;
  hasCeuCertificate: boolean;
  hasChcCertificate: boolean;
  registrationCount: number;
}

export interface ParticipantListResponse {
  data: ParticipantRow[];
  page: number;
  pageSize: number;
  total: number;
}

export interface ParticipantDetail {
  ParticipantID: number;
  SalutationID: number | null;
  AgencyID: number | null;
  StreetTypeID: number | null;
  CityID: number | null;
  StateID: number | null;
  FirstName: string | null;
  LastName: string | null;
  MiddleName: string | null;
  HomePhone: string | null;
  HomeFax: string | null;
  WorkPhone: string | null;
  WorkPhoneExt: string | null;
  HomeAddress1: string | null;
  HomeAddress2: string | null;
  HomeZip: string | null;
  Email: string | null;
  Email2: string | null;
  Email3: string | null;
  Position: string | null;
  GradeLevel: string | null;
  IsParentMailingList: boolean;
  IsTeacherMailingList: boolean;
  IsDirectorMailingList: boolean;
  IsStaff: boolean;
  IsWcpss: boolean;
  HasCeuCertificate: boolean;
  HasChcCertificate: boolean;
  DateOfEntry: string | null;
  UpdatedAt: string | null;
  AgencyName: string | null;
}

export interface ParticipantWrite {
  salutationId?: number | null;
  agencyId?: number | null;
  streetTypeId?: number | null;
  cityId?: number | null;
  stateId?: number | null;
  firstName?: string | null;
  lastName?: string | null;
  middleName?: string | null;
  homePhone?: string | null;
  homeFax?: string | null;
  workPhone?: string | null;
  workPhoneExt?: string | null;
  homeAddress1?: string | null;
  homeAddress2?: string | null;
  homeZip?: string | null;
  email?: string | null;
  email2?: string | null;
  email3?: string | null;
  position?: string | null;
  gradeLevel?: string | null;
  isParentMailingList?: boolean;
  isTeacherMailingList?: boolean;
  isDirectorMailingList?: boolean;
  isStaff?: boolean;
  isWcpss?: boolean;
}

export interface DuplicateMatch {
  participantId: number;
  displayName: string;
  email: string | null;
  agencyName: string | null;
  registrationCount: number;
  matchReason: 'email' | 'name';
}

export interface ParticipantRegistrationRow {
  RegistrationID: number;
  WorkshopID: number | null;
  PaidAmount: number | null;
  RegistrationDate: string | null;
  IsCancelled: boolean;
  Attended: boolean;
  Source: string;
  WorkshopCode: string | null;
  WorkshopName: string | null;
  StartDate: string | null;
}

/* ------------------------------------------------------------------ */
/*  Agencies                                                           */
/* ------------------------------------------------------------------ */

export interface AgencyRow {
  AgencyID: number;
  AgencyName: string | null;
  AgencyShortName: string | null;
  AgencyPhone: string | null;
  AgencyZip: string | null;
  IsOutOfBusiness: boolean;
  IsWorkshopSite: boolean;
  City: string | null;
  AgencyType: string | null;
  ParticipantCount: number;
}

export interface AgencyListResponse {
  data: AgencyRow[];
  page: number;
  pageSize: number;
  total: number;
}

/* ------------------------------------------------------------------ */
/*  Training requests                                                  */
/* ------------------------------------------------------------------ */

/** One row on the Training requests list. */
export interface TrainingRequestRow {
  TrainingRequestID: number;
  AgencyID: number | null;
  AgencyName: string | null;
  RequestDate: string | null;
  RequestedBy: string | null;
  RequestEmail: string | null;
  RequestPhone: string | null;
  /** Free text from Access, e.g. "20-30" â€” not a number. */
  ParticipantCount: string | null;
  InvoiceNum: string | null;
  InvoiceDate: string | null;
  DueDate: string | null;
  AmtDue: number | null;
  IsActive: boolean;
  QuoteCount: number;
  ScheduledCount: number;
  ContactCount: number;
  /**
   * Which form produced this request. Null for rows entered by hand or
   * imported from Access, which belong to neither screen.
   */
  Kind: StoredRequestKind | null;
}

export interface TrainingRequestListResponse {
  data: TrainingRequestRow[];
  page: number;
  pageSize: number;
  total: number;
  counts: {
    all: number;
    active: number;
    invoiced: number;
    uninvoiced: number;
  };
}

/** One request placed on the calendar, keyed on its RequestDate. */
export interface TrainingRequestCalendarEntry {
  trainingRequestId: number;
  agencyName: string | null;
  requestedBy: string | null;
  /** YYYY-MM-DD — the request's RequestDate. */
  date: string;
  participantCount: string | null;
  invoiceNum: string | null;
  isActive: boolean;
  quoteCount: number;
  scheduledCount: number;
}

export interface TrainingRequestCalendarResponse {
  data: TrainingRequestCalendarEntry[];
  /** Matching requests with no RequestDate — they cannot be placed on a calendar. */
  undated: number;
}

export interface TrainingRequestQuote {
  TrainingRequestQuoteID: number;
  WorkshopTypeID: number | null;
  WorkshopType: string | null;
  TopicRequested: string | null;
  Location: string | null;
  NumStudents: string | null;
  NumSessions: number | null;
  DatesRequested: string | null;
  TimesRequested: string | null;
  Duration: string | null;
  SpecialEquip: string | null;
  RequestAmt: number | null;
}

export interface TrainingRequestContact {
  TrainingRequestContactID: number;
  ContactDate: string | null;
  Note: string | null;
}

export interface TrainingRequestScheduled {
  WorkshopID: number | null;
  ScheduledOn: string | null;
  /** Whether the linked id is a workshop or a TPC Universal (a tpcRequest). */
  LinkKind: 'workshop' | 'tpcRequest';
  WorkshopCode: string | null;
  StartDate: string | null;
  WorkshopName: string | null;
}

/**
 * One candidate for the "Link a workshop or TPC Universal" picker on a
 * training request: either a scheduled workshop or another training request
 * of the TPC Universals kind. `kind` tells the two apart.
 */
export interface LinkableTarget {
  kind: 'workshop' | 'tpcRequest';
  /** WorkshopID for a workshop, TrainingRequestID for a TPC Universal. */
  id: number;
  /** The workshop's catalog name, or the TPC request's agency name. */
  label: string;
  /** Workshop code, or the TPC request's requested-by name. */
  detail: string | null;
  /** The workshop's start date, or the TPC request's request date (YYYY-MM-DD). */
  date: string | null;
  /** The workshop's agency, or the TPC request's agency. */
  agencyName: string | null;
}

export interface TrainingRequestPayment {
  PaymentID: number;
  Amount: number | null;
  PaymentDate: string | null;
  PaymentMethod: string | null;
}

/** Full request, as returned by GET /api/training-requests/:id. */
export interface TrainingRequestDetail {
  TrainingRequestID: number;
  AgencyID: number | null;
  AgencyName: string | null;
  AgencyShortName: string | null;
  AgencyPhone: string | null;
  RequestDate: string | null;
  RequestedBy: string | null;
  RequestPhone: string | null;
  RequestExt: number | null;
  RequestEmail: string | null;
  /** Free text describing the training wanted, from the public request form. */
  Description: string | null;
  ParticipantCount: string | null;
  InvoiceNum: string | null;
  InvoiceDate: string | null;
  DueDate: string | null;
  AmtDue: number | null;
  IsActive: boolean;
  /** Which form produced this request; null for hand-entered or imported rows. */
  Kind: StoredRequestKind | null;
  quotes: TrainingRequestQuote[];
  contacts: TrainingRequestContact[];
  scheduled: TrainingRequestScheduled[];
  payments: TrainingRequestPayment[];
  /**
   * The answers the agency submitted on the training-request form, grouped by
   * the page they saw. Empty for requests made before answers were recorded.
   */
  formAnswers: TrainingRequestFormAnswerGroup[];
  /**
   * The questions of the training-request form in use, so the drawer can edit
   * the answers on the Form answers tab. Empty when no such form exists.
   */
  formQuestions: TrainingRequestFormQuestion[];
}

/** One page of a submitted training-request form, with its answers. */
export interface TrainingRequestFormAnswerGroup {
  /** The page title the requester saw. Null when the form had no pages. */
  title: string | null;
  answers: TrainingRequestFormAnswer[];
}

/** One answer on a training request, as the drawer reads and edits it. */
export interface TrainingRequestFormAnswer {
  questionKey: string;
  fieldType: string;
  label: string;
  value: string;
  raw: string | null;
  agencyId: number | null;
}

/** One question of the training-request form, for the editable answers tab. */
export interface TrainingRequestFormQuestion {
  questionKey: string;
  label: string;
  helpText: string | null;
  placeholder: string | null;
  fieldType: string;
  isRequired: boolean;
  options: string[];
  maxLength: number | null;
  pageTitle: string | null;
  branchOnQuestionKey: string | null;
  branchOptionValue: string | null;
}

/** Writable fields â€” camelCase, matches the API contract. */
export interface TrainingRequestWrite {
  agencyId?: number | null;
  requestDate?: string | null;
  requestedBy?: string | null;
  requestPhone?: string | null;
  requestExt?: number | null;
  requestEmail?: string | null;
  description?: string | null;
  participantCount?: string | null;
  invoiceNum?: string | null;
  invoiceDate?: string | null;
  dueDate?: string | null;
  amtDue?: number | null;
  isActive?: boolean;
}

/** Full agency record, as returned by GET /api/agencies/:id. */
export interface AgencyDetail {
  AgencyID: number;
  AgencyName: string | null;
  AgencyShortName: string | null;
  AgencyTypeID: number | null;
  FacilityTypeID: number | null;
  CountyID: number | null;
  CityID: number | null;
  StateID: number | null;
  StreetTypeID: number | null;
  AgencyAddress1: string | null;
  AgencyAddress2: string | null;
  AgencyZip: string | null;
  AgencyPhone: string | null;
  AgencyFax: string | null;
  AgencyEmail: string | null;
  AgencyWebsite: string | null;
  DirectorFirstName: string | null;
  DirectorLastName: string | null;
  AltContactFirstName: string | null;
  AltContactLastName: string | null;
  IsOutOfBusiness: boolean;
  IsWorkshopSite: boolean;
  Notes: string | null;
  City: string | null;
  State: string | null;
  County: string | null;
}

/** Writable fields â€” camelCase, matches the API contract. */
export interface AgencyWrite {
  agencyName?: string | null;
  agencyShortName?: string | null;
  agencyTypeId?: number | null;
  facilityTypeId?: number | null;
  countyId?: number | null;
  cityId?: number | null;
  stateId?: number | null;
  streetTypeId?: number | null;
  agencyAddress1?: string | null;
  agencyAddress2?: string | null;
  agencyZip?: string | null;
  agencyPhone?: string | null;
  agencyFax?: string | null;
  agencyEmail?: string | null;
  agencyWebsite?: string | null;
  directorFirstName?: string | null;
  directorLastName?: string | null;
  altContactFirstName?: string | null;
  altContactLastName?: string | null;
  isOutOfBusiness?: boolean;
  isWorkshopSite?: boolean;
  notes?: string | null;
}

/* ------------------------------------------------------------------ */
/*  Presenters and staff                                               */
/* ------------------------------------------------------------------ */

export interface PresenterRow {
  PresenterStaffID: number;
  FirstName: string | null;
  LastName: string | null;
  HomeEmail: string | null;
  WorkPhone: string | null;
  CellPhone: string | null;
  IsRetired: boolean;
  AgencyName: string | null;
  WorkshopCount: number;
}

export interface PresenterListResponse {
  data: PresenterRow[];
  page: number;
  pageSize: number;
  total: number;
}

/** Full presenter record, as returned by GET /api/presenters/:id. */
export interface PresenterDetail {
  PresenterStaffID: number;
  SalutationID: number | null;
  AgencyID: number | null;
  CityID: number | null;
  StateID: number | null;
  FirstName: string | null;
  LastName: string | null;
  MiddleName: string | null;
  WorkPhone: string | null;
  Extension: number | null;
  HomePhone: string | null;
  CellPhone: string | null;
  HomeEmail: string | null;
  Address: string | null;
  Zip: string | null;
  IsRetired: boolean;
  AgencyName: string | null;
  City: string | null;
  State: string | null;
  Salutation: string | null;
}

/** Writable fields â€” camelCase, matches the API contract. */
export interface PresenterWrite {
  salutationId?: number | null;
  agencyId?: number | null;
  cityId?: number | null;
  stateId?: number | null;
  firstName?: string | null;
  lastName?: string | null;
  middleName?: string | null;
  workPhone?: string | null;
  extension?: number | null;
  homePhone?: string | null;
  cellPhone?: string | null;
  homeEmail?: string | null;
  address?: string | null;
  zip?: string | null;
  isRetired?: boolean;
}

/* ------------------------------------------------------------------ */
/*  Workshop catalog                                                   */
/* ------------------------------------------------------------------ */

export interface WorkshopNameRow {
  WorkshopNameID: number;
  WorkshopName: string | null;
  ShortName: string | null;
  ECourseNum: number | null;
  IsLiteracy: boolean;
  Ages: string | null;
  /** 1 when a description exists, 0 when it does not. */
  HasDescription: number;
  WorkshopCount: number;
}

export interface WorkshopNameListResponse {
  data: WorkshopNameRow[];
  page: number;
  pageSize: number;
  total: number;
}

/** Full catalog entry, as returned by GET /api/workshop-names/:id. */
export interface WorkshopNameDetail {
  WorkshopNameID: number;
  AgesID: number | null;
  WorkshopName: string | null;
  ShortName: string | null;
  ECourseNum: number | null;
  WLCourse: number | null;
  Prerequisites: string | null;
  Description: string | null;
  TopicNums: string | null;
  IsLiteracy: boolean;
  Ages: string | null;
}

/** Writable fields â€” camelCase, matches the API contract. */
export interface WorkshopNameWrite {
  agesId?: number | null;
  workshopName?: string | null;
  shortName?: string | null;
  eCourseNum?: number | null;
  wlCourse?: number | null;
  prerequisites?: string | null;
  description?: string | null;
  topicNums?: string | null;
  isLiteracy?: boolean;
}

/* ------------------------------------------------------------------ */
/*  Payments and receipts                                              */
/* ------------------------------------------------------------------ */

export interface PaymentRow {
  RegistrationID: number;
  PaidAmount: number | null;
  PaidDate: string | null;
  ReceiptNumber: number | null;
  CheckNumber: number | null;
  CheckTotal: number | null;
  IsCancelled: boolean;
  IsScholarship: boolean;
  Notes: string | null;
  PaymentMethod: string | null;
  ParticipantID: number | null;
  FirstName: string | null;
  LastName: string | null;
  WorkshopID: number | null;
  WorkshopCode: string | null;
  WorkshopName: string | null;
  PaymentID: number | null;
  PaymentRecordTotal: number | null;
  Payee: string | null;
}

export interface PaymentListResponse {
  data: PaymentRow[];
  page: number;
  pageSize: number;
  total: number;
  /** Totals for the whole filtered set, not just the page. */
  totals: { total: number; paid: number; refunded: number };
  /** The date window actually applied, after the current-month default. */
  window: { from: string | null; to: string | null };
}

export interface PaymentDetail extends PaymentRow {
  PaymentMethodID: number | null;
  PaymentCheckNumber: number | null;
  PaymentReceiptNumber: number | null;
  /** Participant's email. Named Email on core.Participant; HomeEmail is a
   *  PresenterStaff column and does not exist here. */
  Email: string | null;
  StartDate: string | null;
  SchoolYear: string | null;

  /**
   * Set when this payment was written by School Cash matching.
   *
   * The matcher records the vendor row it paid on `core.ScoRow`, so these
   * point back at the upload and the exact line — the provenance of the
   * money. Null for payments keyed in by hand.
   */
  ScoImportID: number | null;
  ScoRowID: number | null;
  ScoRowNumber: number | null;
  ScoFileName: string | null;
  ScoUploadedAt: string | null;
}

export interface PaymentWrite {
  paidAmount?: number | null;
  paidDate?: string | null;
  paymentMethodId?: number | null;
  receiptNumber?: number | null;
  checkNumber?: number | null;
  payeeId?: number | null;
}

/**
 * A payment taken by staff for a registration that already exists â€” a check
 * that arrived late, a cash payment, an invoice settled by transfer.
 *
 * The registration is created when `workshopId` is supplied. Without one the
 * payment is recorded on its own: there is no workshop to enrol the
 * participant in, so no registration is invented for it.
 */
export interface PaymentCreate {
  participantId: number;
  workshopId?: number | null;
  /** Defaults to today. */
  paidDate?: string | null;
  paidAmount: number;
  paymentMethodId?: number | null;
  receiptNumber?: number | null;
  checkNumber?: number | null;
  notes?: string | null;
}

export interface PaymentCreateResponse {
  /** The registration the payment landed on, or null when none was created. */
  registrationId: number | null;
  participantId: number;
}

export interface PaymentSummary {
  byYear: {
    SchoolYearID: number;
    SchoolYear: string | null;
    Registrations: number;
    Amount: number;
  }[];
  byMethod: {
    PaymentMethodID: number;
    PaymentMethod: string | null;
    Registrations: number;
    Amount: number;
  }[];
}

/* ------------------------------------------------------------------ */
/*  Public registration                                                */
/* ------------------------------------------------------------------ */

export type PublicLinkStatus = 'open' | 'closed' | 'not-yet-open' | 'revoked' | 'full';

/** A standalone form's public link state (GET /api/forms/:id/link). */
export interface FormLinkState {
  formTemplateId: number;
  formName: string;
  kind: FormTemplateKind;
  isArchived: boolean;
  /** False until the form is published; a draft cannot be shared. */
  hasPublishedVersion: boolean;
  /** The newest published version, offered as the one to pin. */
  latestPublishedVersionId: number | null;
  link: {
    slug: string;
    url: string;
    isActive: boolean;
    formTemplateVersionId: number | null;
    /** A newer version has been published since this link was created. */
    isBehindLatest: boolean;
    createdBy: string;
    createdAt: string;
  } | null;
}

export interface RegistrationLinkState {
  workshop: {
    workshopId: number;
    workshopCode: string | null;
    workshopName: string | null;
    isRegistrationOpen: boolean;
    maxEnrollment: number | null;
  };
  link: {
    slug: string;
    url: string;
    isActive: boolean;
    webSeatCap: number | null;
    opensAt: string | null;
    closesAt: string | null;
    /** Send the registrant to PaymentUrl after a successful submission. */
    redirectToPayment: boolean;
    paymentUrl: string | null;
    /** The form version this link asks. Null = the built-in form. */
    formTemplateVersionId: number | null;
    webRegistrations: number;
    createdBy: string;
    createdAt: string;
  } | null;
}

/** One session option offered by a `session` form question. */
export interface PublicSessionOption {
  workshopSessionId: number;
  /** Stored as the answer, e.g. "10:00 AM â€“ 11:00 AM". */
  label: string;
  startTime: string | null;
  endTime: string | null;
}

export interface PublicLinkState {  state: PublicLinkStatus;  /**
 * Where a submission goes. `trainingRequest` and `tpcRequest` mean the link
 * is a standalone form with no workshop, so the page renders the form alone;
 * both store their answers in core.TrainingRequest.
   */
kind: 'registration' | 'trainingRequest' | 'tpcRequest';
  /** Seats left, from the live roster. Null when the workshop is uncapped. */
  seatsRemaining: number | null;
  /**
   * The form version this link is pinned to, or null when the link uses the
   * built-in form. Workshop details always render regardless.
   */
  form: FormVersion | null;
  /**
   * The workshop's sessions, sent only when the pinned form asks for one via
   * a `session` question. Empty otherwise.
   */
  sessions: PublicSessionOption[];
  /** The form's own banner, or null when it uses the standard lockup. */
  headerImageUrl: string | null;
  /** Required alongside the banner; the heading is inside the pixels. */
  headerAltText: string | null;
  /**
   * The sentence under the heading, as sanitised rich text. Null when the form
   * has none, in which case the page shows its built-in wording for the kind.
   */
  introText: string | null;
  opensAt: string | null;
  /** True when staff configured a payment redirect for this link. */
  redirectToPayment: boolean;
  paymentUrl: string | null;
  workshop: {
    title: string | null;
    code: string | null;
    startDate: string | null;
    endDate: string | null;
    startTime: string | null;
    endTime: string | null;
    room: number | null;
    location: string | null;
    cost: number | null;
    credit: string | null;
    ceus: number | null;
    /** How the workshop is delivered. Null when staff have not set one. */
    deliveryType: WorkshopDeliveryType | null;
  };
}

/**
 * The public page's payload for a version, as the staff preview receives it.
 * Same shape as the live page so one component renders both.
 */
export interface FormPreviewState extends PublicLinkState {
  preview: {
    formName: string;
    versionNumber: number | null;
    isPublished: boolean;
  };
  /**
   * True when `workshop` is a stand-in — the form has no live link yet, so the
   * preview borrows the next workshop on the calendar. The page says so rather
   * than presenting it as the form's own workshop.
   */
  workshopSample?: boolean;
}

/** Header image state for the form editor. */
export interface FormHeaderState {
  hasHeaderImage: boolean;
  headerAltText: string | null;
  /** Authenticated bytes for the editor and the preview. */
  headerImageUrl: string | null;
  /** The editable sentence under the heading; null means the built-in one. */
  introText: string | null;
}

/** Who the registrant is. Drives which questions the public form asks. */export type RegistrantRole = 'Educator' | 'Parent/caregiver';

export interface PublicRegisterRequest {
  // A training request form asks none of these, so they are optional here and
  // enforced server-side only for the registration kind.
  firstName?: string;
  lastName?: string;
  email?: string;
  /** Required for a registration form â€” it branches on this. */
  registrantRole?: RegistrantRole;
  phone?: string;
  agencyId?: number | null;
  /** Educator only â€” ages of the students in the class. */
  classAges?: string;
  /** Parent/caregiver only â€” ages of the registrant's children. */
  childrenAges?: string;
  /** Parent/caregiver only â€” details for a second caregiver. */
  secondCaregiverInfo?: string;
  paymentMethod?: string;
  notes?: string;
  /** Honeypot â€” must stay empty. */
  website?: string;
  elapsedMs?: number;
  /** Custom answers keyed by QuestionKey, for links pinned to a form version. */
  answers?: Record<string, string | string[] | null>;
}

/* ------------------------------------------------------------------ */
/*  Certificates                                                       */
/* ------------------------------------------------------------------ */

export type CertificateType = 'CEU' | 'CHC';

export interface CertificateFieldVisibility {
  name: boolean;
  certificateType: boolean;
  programTitle: boolean;
  programDirector: boolean;
  inclusiveDates: boolean;
  unitsOfRenewalCredit: boolean;
  agency: boolean;
  employedBy: boolean;
  roleFlags: boolean;
  ssn: boolean;
  homeAddress: boolean;
  expirationDate: boolean;
}

export interface CertificateTemplateRow {
  CertificateTemplateID: number;
  SchoolYearID: number;
  SchoolYear: string | null;
  CertificateType: CertificateType;
  /** How staff tell several templates of the same type apart. */
  Name: string | null;
  Title: string | null;
  Subtitle: string | null;
  LogoPath: string | null;
  LogoAssetID: number | null;
  HasLogo: boolean;
  ProgramDirectorName: string | null;
  ProgramDirectorTitle: string | null;
  ApprovingDirectorName: string | null;
  ApprovingDirectorTitle: string | null;
  CreditUnitLabel: string | null;
  FooterText: string | null;
  VisibleFields: CertificateFieldVisibility;
  /** 'portrait' (8.5x11) or 'landscape' (11x8.5). */
  Layout: 'portrait' | 'landscape';
  UpdatedBy: string | null;
  UpdatedAt: string;
}

export interface CertificateTemplateWrite {
  name?: string | null;
  title?: string | null;
  subtitle?: string | null;
  programDirectorName?: string | null;
  programDirectorTitle?: string | null;
  approvingDirectorName?: string | null;
  approvingDirectorTitle?: string | null;
  creditUnitLabel?: string | null;
  footerText?: string | null;
  visibleFields?: Partial<CertificateFieldVisibility>;
  layout?: 'portrait' | 'landscape';
}

export interface CertificateEligibleRow {
  ParticipantID: number;
  SchoolYearID: number;
  FirstName: string | null;
  LastName: string | null;
  MiddleName: string | null;
  Email: string | null;
  AgencyName: string | null;
  WorkshopCount: number;
  TotalHours: number | null;
  TotalCeus: number | null;
  FirstDate: string | null;
  LastDate: string | null;
  MissingHoursCount: number;
  HasIssued: number;
}

export interface CertificateEligibleResponse {
  data: CertificateEligibleRow[];
  page: number;
  pageSize: number;
  total: number;
}

export interface CertificateOverrideRow {
  CertificateOverrideID: number;
  CustomText: string | null;
  CustomTextLabel: string | null;
  ImageAssetID: number | null;
  ImageAltText: string | null;
  ImagePlacement: 'header' | 'body' | 'footer' | null;
  UpdatedAt: string;
  ImageContentType: string | null;
}

export interface CertificateOverrideWrite {
  schoolYearId: number;
  certificateType: CertificateType;
  customText?: string | null;
  customTextLabel?: string | null;
  imageAltText?: string | null;
  imagePlacement?: 'header' | 'body' | 'footer' | null;
  /** Full data URI, or null to remove the image. */
  imageData?: string | null;
  imageContentType?: string;
  imageFileName?: string;
}
/* ------------------------------------------------------------------ */
/*  Reports                                                            */
/* ------------------------------------------------------------------ */

export type ReportGroup =
  | 'attendance'
  | 'workshops'
  | 'evaluations'
  | 'surveys'
  | 'demographics'
  | 'operational';

export interface ReportParameter {
  key: string;
  label: string;
  type: 'school-year' | 'date' | 'category' | 'workshop';
  required?: boolean;
}

export interface ReportColumn {
  key: string;
  label: string;
  align?: 'left' | 'right';
}

export interface ReportCatalogueItem {
  key: string;
  title: string;
  description: string;
  group: ReportGroup;
  replaces: string;
  parameters: ReportParameter[];
  columns: ReportColumn[];
}

export interface ReportFinancialLink {
  title: string;
  description: string;
  href: string;
  replaces: string;
}

export interface ReportCatalogueResponse {
  data: ReportCatalogueItem[];
  links: ReportFinancialLink[];
  /** Most recent school year each report can produce rows for. */
  defaultSchoolYearByReport: Record<string, number | null>;
}

export interface ReportRunResponse {
  key: string;
  title: string;
  columns: ReportColumn[];
  parameters: Record<string, string | number>;
  data: Record<string, string | number | null>[];
  total: number;
  truncated: boolean;
}

/* ------------------------------------------------------------------ */
/*  Evaluations (post-workshop evaluation surveys)                     */
/* ------------------------------------------------------------------ */

/**
 * One evaluation type, with how much data it actually has.
 *
 * Three of the seven types have a question catalog but have never received a
 * response. The screen keeps them selectable and says so, rather than hiding
 * them and leaving staff to wonder whether the page is broken.
 */
export interface EvaluationTypeSummary {
  evalTypeId: number;
  name: string;
  workshops: number;
  responses: number;
}

/** The rating distribution for one question, plus the average that qualifies it. */
export interface EvaluationQuestionRow {
  evalQuestId: number | null;
  question: string;
  evalType: string | null;
  responses: number;
  r1: number;
  r2: number;
  r3: number;
  r4: number;
  r5: number;
  avg: number | null;
}

export interface EvaluationSummary {
  /** Responses counted: legacy ratings plus new rating answers. */
  responses: number;
  workshops: number;
  /** 1–5 counts across every question, for the headline distribution. */
  distribution: { rating: number; count: number }[];
  avg: number | null;
  /** Free-text entries across all five tables. */
  comments: number;
  /** Why the result is empty, when it is. Null when there is data. */
  emptyReason: string | null;
}

/** Which free-text table a tab reads. */
export type EvaluationFreeTextKind =
  | 'likedMost'
  | 'likedLeast'
  | 'practices'
  | 'comments'
  | 'presenterComments';

export interface EvaluationFreeTextRow {
  workshopId: number;
  workshopCode: string | null;
  workshopName: string;
  startDate: string | null;
  evalType: string | null;
  text: string;
}

export interface EvaluationWorkshopOption {
  workshopId: number;
  workshopCode: string | null;
  workshopName: string;
  startDate: string | null;
  endDate: string | null;
  schoolYear: string | null;
  evalType: string | null;
  /** True once the workshop has concluded, so an evaluation link may be sent. */
  concluded: boolean;
  responses: number;
}

/** The link staff share to collect evaluations for one workshop. */
export interface EvaluationLink {
  registrationLinkId: number;
  slug: string;
  isActive: boolean;
  formTemplateId: number;
  formTemplateVersionId: number | null;
  responses: number;
  createdAt: string;
}

/* ------------------------------------------------------------------ */
/*  Scheduled report subscriptions                                     */
/* ------------------------------------------------------------------ */

/** Date parameters are stored as tokens, resolved when the report fires. */
export type ReportDateToken = 'last-7-days' | 'last-week' | 'this-week';

export interface ReportSubscriptionParams {
  /** A pinned school year, or `current` to use the report's own default. */
  schoolYearId?: number | 'current';
  from?: ReportDateToken;
  to?: ReportDateToken;
  categoryId?: number;
  workshopId?: number;
}

/* ------------------------------------------------------------------ */
/*  Developer status                                                   */
/* ------------------------------------------------------------------ */

export type StatusCheckStatus = 'ok' | 'warn' | 'fail';

export interface StatusCheck {
  key: string;
  label: string;
  status: StatusCheckStatus;
  /** One line a non-developer can act on. */
  detail: string;
  /** Extra facts for whoever is debugging. Never contains a secret. */
  facts?: Record<string, string | number | boolean | null>;
  latencyMs?: number;
}

export interface StatusReport {
  /** The worst of the individual results. */
  overall: StatusCheckStatus;
  checkedAt: string;
  uptimeSeconds: number;
  version: string;
  checks: StatusCheck[];
}

/* ------------------------------------------------------------------ */
/*  Appearance                                                         */
/* ------------------------------------------------------------------ */

/** The login screen's left-hand panel. Workspace-wide, chosen by an admin. */
export type LoginTheme =
  | 'blue'
  | 'classroom'
  | 'garden'
  | 'night'
  | 'paper'
  | 'photo-1'
  | 'photo-2'
  | 'photo-3'
  | 'photo-4'
  | 'photo-5'
  | 'photo-6'
  | 'photo-7';

export interface AppearanceState {
  loginTheme: LoginTheme;
  themes: LoginTheme[];
}

export interface ReportSubscription {  reportSubscriptionId: number;  reportKey: string;
  reportTitle: string;
  params: ReportSubscriptionParams;
  /** 0 = Sunday .. 6 = Saturday. */
  dayOfWeek: number;
  sendHour: number;
  isActive: boolean;
  lastSentOn: string | null;
  /** Set when the report disappeared from the registry. */
  disabledReason: string | null;
  createdAt: string;
  lastSend: {
    sentAt: string;
    rowsInReport: number | null;
    succeeded: boolean;
    error: string | null;
  } | null;
}

/* ------------------------------------------------------------------ */
/*  Visual reports                                                     */
/* ------------------------------------------------------------------ */

/**
 * One point on a chart. `label` is what the axis shows; `value` is what the
 * bar or slice represents. Extra numeric keys are allowed so a chart can
 * carry a second measure (a count and an amount, say) without a new shape.
 */
export interface ChartPoint {
  label: string;
  value: number;
  [extra: string]: string | number;
}

/**
 * Every chart endpoint returns this, so the frontend has one fetch pattern.
 *
 * `note` is not decoration: several charts count something that reads
 * differently from what a viewer assumes (registrations rather than people,
 * revenue including refunds). The wording lives next to the query that
 * produces the number.
 */
export interface ChartSeries {
  data: ChartPoint[];
  /** Sum of `value`, for the card subtitle. */
  total: number;
  /** True when there is nothing to draw â€” the card shows a message instead. */
  isEmpty: boolean;
  note: string | null;
  /** Unit for the axis and tooltip, e.g. "registrations" or "USD". */
  unit: string;
}

/** The charts the Visual Reports page renders. */
export type ChartKey =
  | 'registrations-by-month'
  | 'attendance-outcomes'
  | 'workshops-by-category'
  | 'revenue-by-year'
  | 'top-agencies';
/* ------------------------------------------------------------------ */
/*  Notifications                                                      */
/* ------------------------------------------------------------------ */

export interface NotificationRow {
  NotificationID: number;
  Kind: string;
  Title: string;
  Body: string | null;
  LinkPath: string | null;
  WorkshopID: number | null;
  CreatedAt: string;
  IsRead: boolean;
  IsArchived: boolean;
}

/** Which slice of a user's notifications a list request returns. */
export type NotificationView = 'all' | 'unread' | 'archived';

export interface NotificationListResponse {
  data: NotificationRow[];
  unread: number;
  /** Rows matching the view, ignoring paging â€” drives the "view all" pager. */
  total: number;
  /** Archived rows, so the filter can show a count without a second request. */
  archived: number;
  limit: number;
  offset: number;
}

/**
 * One kind of notification the app can raise.
 *
 * Declared in code rather than stored, because each kind is produced by a
 * specific piece of logic — a catalogue row cannot make one fire. This list
 * exists so staff can see what the system will tell them about, and so adding
 * a kind has an obvious home.
 */
export interface NotificationKindInfo {
  kind: string;
  label: string;
  description: string;
  /** Which roles receive it today. */
  audience: string;
  /** True once the producing code is wired up. */
  active: boolean;
  /** Whether this kind is switched on. Workspace-wide, not per user. */
  enabled: boolean;
}

export interface NotificationCatalogueResponse {
  kinds: NotificationKindInfo[];
  /** How each notification reaches people. */
  channels: { key: string; label: string; description: string; enabled: boolean }[];
  /** Recent traffic, so the page is not just documentation. */
  stats: { total: number; last7Days: number; unreadForMe: number };
}

export interface WorkshopNotificationSettings {
  workshopId: number;
  capacity: number | null;
  registered: number;
  percentFull: number | null;
  notifyPercentFull: number | null;
  lastNotifiedAt: string | null;
}
/* ------------------------------------------------------------------ */
/*  Form Designer                                                      */
/* ------------------------------------------------------------------ */

export type FormFieldType =
  | 'text'
  | 'longtext'
  | 'number'
  | 'select'
  | 'radio'
  | 'checkbox'
  /** Live type-ahead over core.Agency; stores the chosen AgencyID. */
  | 'agency'
  /**
   * The workshop's own sessions, resolved when the page loads. Stores the
   * chosen session's label (e.g. "10:00 AM â€“ 11:00 AM"), so the answer stays
   * readable even after a session is edited or removed.
   */
  | 'session'
  /** A 1–5 evaluation rating. Only evaluation forms use these. */
  | 'rating'
  /** A 1–5 rating with a per-question legend. Only evaluation forms use these. */
  | 'scale';

export interface FormQuestion {
  formQuestionId: number;
  sortOrder: number;
  questionKey: string;
  label: string;
  helpText: string | null;
  placeholder: string | null;
  fieldType: FormFieldType;
  isRequired: boolean;
  options: string[];
  maxLength: number | null;
  mapsToColumn: string | null;
  isBuiltIn: boolean;
  /** Shown only when this question's answer matches branchOptionValue. */
  branchOnQuestionKey: string | null;
  branchOptionValue: string | null;
  /** The page this question is asked on. Null = the page-less form. */
  pageId: number | null;
  /**
   * The legacy evaluation question this one mirrors, so a new answer pools
   * with the historical ones. Null for every non-evaluation form.
   */
  evalQuestId: number | null;
}

/** One page of a paginated form. A version with no pages is a single form. */
export interface FormPage {
  formPageId: number;
  sortOrder: number;
  title: string;
  subtitle: string | null;
}

/** A question as sent by the editor â€” ids are assigned server-side. */
export interface FormQuestionDraft {
  sortOrder: number;
  questionKey: string;
  label: string;
  helpText?: string | null;
  placeholder?: string | null;
  fieldType: FormFieldType;
  isRequired: boolean;
  options: string[];
  maxLength?: number | null;
  mapsToColumn?: string | null;
  isBuiltIn: boolean;
  /** Question key whose answer gates this one. Null = always shown. */
  branchOnQuestionKey?: string | null;
  branchOptionValue?: string | null;
  /**
   * Page this question belongs to. On save it is the page's TEMPORARY key
   * (`FormPageDraft.key`), because real ids are assigned server-side.
   */
  pageKey?: string | null;
}

/** A page as sent by the editor. `key` is a client-side handle, not an id. */
export interface FormPageDraft {
  key: string;
  title: string;
  subtitle?: string | null;
}

export interface FormVersion {
  formTemplateVersionId: number;
  formTemplateId: number;
  versionNumber: number;
  publishedAt: string | null;
  publishedBy: string | null;
  questions: FormQuestion[];
  /** Ordered pages. Empty for a version that shows one continuous form. */
  pages: FormPage[];
}

export interface FormVersionSummary {
  formTemplateVersionId: number;
  versionNumber: number;
  publishedAt: string | null;
  publishedBy: string | null;
  createdBy: string;
  createdAt: string;
  questionCount: number;
}

export interface FormTemplateSummary {
  formTemplateId: number;
  name: string;
  description: string | null;
  isActive: boolean;
  /** Where submissions are stored. */
  kind: FormTemplateKind;
  currentVersionId: number | null;
  currentVersionNumber: number | null;
  isPublished: boolean;
  isArchived: boolean;
  archivedAt: string | null;
  updatedAt: string | null;
}

/**
 * Where a form's submissions are stored.
 *
 * `registration` writes a Participant/Registration; `trainingRequest` writes a
 * core.TrainingRequest, so the submission appears on the Training requests
 * screen instead of the registrations list.
 */
export type FormTemplateKind =
  | 'registration'
  | 'trainingRequest'
  | 'tpcRequest'
  | 'evaluation';

/**
 * The kinds whose submissions are stored in core.TrainingRequest, and so
 * appear on one of the request screens. `trainingRequest` and `tpcRequest`
 * share the table but are listed separately.
 */
export type StoredRequestKind = 'trainingRequest' | 'tpcRequest';

/** One registration's custom answers. */
export interface FormAnswerGroup {
  registrationId: number;
  participantName: string | null;
  workshopId?: number;
  workshopCode?: string | null;
  workshopName?: string | null;
  startDate?: string | null;
  answers: { questionKey: string; label: string; value: string | null }[];
}

/* ------------------------------------------------------------------ */
/*  Webhooks                                                           */
/* ------------------------------------------------------------------ */

export interface WebhookRow {
  WebhookID: number;
  Title: string;
  Description: string | null;
  Url: string;
  JsonSchema: string | null;
  /** 'json' sends the schema shape; 'slack' wraps it for Slack's webhook format. */
  PayloadFormat: 'json' | 'slack';
  IsActive: boolean;
  CreatedBy: string | null;
  CreatedAt: string;
  UpdatedBy: string | null;
  UpdatedAt: string;
  DeliveryCount: number;
  LastSucceeded: boolean | null;
  LastAttemptAt: string | null;
}

export interface WebhookWrite {
  title: string;
  description?: string | null;
  url: string;
  jsonSchema?: string | null;
  payloadFormat?: 'json' | 'slack';
  isActive?: boolean;
  secret?: string | null;
}

export interface WebhookTestResult {
  succeeded: boolean;
  statusCode: number | null;
  error: string | null;
  durationMs: number;
  payload: Record<string, unknown>;
}

export interface WebhookDeliveryRow {
  WebhookDeliveryID: number;
  EventKind: string;
  StatusCode: number | null;
  Succeeded: boolean;
  Error: string | null;
  DurationMs: number | null;
  AttemptedAt: string;
}

/* ------------------------------------------------------------------ */
/*  School Cash Online matching                                        */
/* ------------------------------------------------------------------ */

/**
 * How sure the matcher is about a row.
 *
 *  - `High`      the row resolves to exactly one registration
 *  - `Low`       the purchaser has several unpaid registrations and the amount
 *                did not settle which one â€” an admin must choose
 *  - `None`      the purchaser email is unknown or has nothing unpaid
 *  - `Duplicate` this vendor row became a payment in an earlier upload
 *  - `Ignored`   an admin dismissed the row (e.g. a refund or a non-workshop item)
 */
export type ScoMatchConfidence = 'High' | 'Low' | 'None' | 'Duplicate' | 'Ignored';

export type ScoMatchMethod =
  | 'email'
  | 'email+amount'
  | 'email+workshop'
  | 'manual'
  | 'duplicate'
  | 'none';

/**
 * `Discarded` is retained in the type because older rows may still carry it,
 * but discarding now deletes the upload outright, so it is never written.
 */
export type ScoImportStatus = 'Staged' | 'Applied' | 'Discarded';

/** One distinct item in an upload, with the workshop it resolves to. */
export interface ScoItemRow {
  ScoItemID: number;
  ItemName: string;
  TotalRows: number;
  ItemBalance: number | null;
  WorkshopID: number | null;
  ResolvedBy: 'Auto' | 'Manual' | 'Created' | null;
  SuggestionScore: number | null;
  SuggestedWorkshopID: number | null;
  SuggestedWorkshopName: string | null;
  SuggestedWorkshopCode: string | null;
  WorkshopName: string | null;
  WorkshopCode: string | null;
  WorkshopDate: string | null;
  /** Advisory label: a workshop, a site booking, or a classroom discount. */
  ItemKind: 'Workshop' | 'SiteBooking' | 'Discount';
  /**
   * What the matcher would do with this item's rows, so the workshop screen
   * can say "29 rows already paid" instead of leaving an admin to find out
   * only after they continue.
   */
  MatchSummary: ScoItemMatchSummary;
}

/** How an item's rows stand against the matcher, counted when the item is resolved. */
export interface ScoItemMatchSummary {
  /** Rows whose registration is matched and waiting to be applied. */
  ready: number;
  /** Rows already paid by an earlier apply from this upload. */
  applied: number;
  /** Rows an admin matched by hand or dismissed. */
  handled: number;
  /** Rows the matcher could not settle â€” a person has to. */
  needsReview: number;
  /**
   * Rows matched to a place that is already paid for. Counted as matched, but
   * nothing will ever be applied for them.
   */
  alreadyPaid: number;
  /** Rows that would become payments if this item were applied now. */
  applicable: number;
}

export interface ScoItemsResponse {
  rows: ScoItemRow[];
  total: number;
  unresolved: number;
  /** Items with no workshop that are not workshops at all (bookings, discounts). */
  notWorkshops: number;
  /** Items with no workshop that genuinely need one chosen. */
  needsWorkshop: number;
  /** True once every item has a workshop â€” payment matching may then run. */
  ready: boolean;
}

/** A workshop an admin can pick from. */
export interface ScoWorkshopOption {
  workshopId: number;
  workshopName: string;
  workshopCode: string | null;
  startDate: string | null;
  price: number | null;
}

/** One uploaded Item Order Report. */
export interface ScoImportRow {
  ScoImportID: number;
  FileName: string;
  /** "RowCount" is a T-SQL keyword, so the column and this field are TotalRows. */
  TotalRows: number;
  MatchedCount: number;
  ReviewCount: number;
  IgnoredCount: number;
  AppliedCount: number;
  Status: ScoImportStatus;
  UploadedBy: string;
  UploadedAt: string;
  AppliedBy: string | null;
  AppliedAt: string | null;
}

export interface ScoImportListResponse {
  rows: ScoImportRow[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * A registration an admin can pick from when matching by hand.
 *
 * The PascalCase names are the SQL column names, passed through unchanged â€”
 * the same convention the older row types use.
 */
export interface ScoCandidate {
  RegistrationID: number;
  ParticipantID: number;
  ParticipantName: string;
  WorkshopID: number;
  WorkshopName: string | null;
  WorkshopCode: string | null;
  WorkshopDate: string | null;
  WorkshopPrice: number | null;
  PaidAmount: number | null;
  Owed: number | null;
  isCurrent: boolean;
}

/** One line of the uploaded file, with what the matcher decided. */
export interface ScoRowRow {
  ScoRowID: number;
  ScoImportID: number;
  RowNumber: number;
  PurchaserEmail: string | null;
  PurchaserName: string | null;
  /**
   * 1 when a participant exists for the purchaser's email, 0 when none does.
   *
   * Deliberately independent of `ParticipantID`, which is only populated once
   * a registration has been matched. The "Not found" badge means we looked and
   * found nobody, not that matching has yet to run.
   */
  PurchaserFound: number;
  ItemId: string | null;
  ItemName: string | null;
  /** The item price â€” what the matcher compares against. */
  ItemBalance: number | null;
  /** The gross charge, item price plus the online fee. */
  PaidAmount: number | null;
  TransactionFee: number | null;
  PurchasedDate: string | null;
  Owing: number | null;
  Refunded: number | null;

  MatchedRegistrationID: number | null;
  MatchConfidence: ScoMatchConfidence | null;
  MatchMethod: ScoMatchMethod | null;
  MatchNote: string | null;
  IgnoreReason: string | null;
  AppliedPaymentID: number | null;

  /** Context for the matched registration, when there is one. */
  ParticipantID: number | null;
  ParticipantName: string | null;
  WorkshopID: number | null;
  WorkshopName: string | null;
  WorkshopCode: string | null;
  WorkshopDate: string | null;
  RegistrationOwed: number | null;
}

export interface ScoImportDetail extends ScoImportRow {
  rows: ScoRowRow[];
  /** Counts by confidence, so the header can render without re-counting. */
  counts: Record<ScoMatchConfidence, number>;
}

/** Result of applying a staged import. */
export interface ScoApplyResult {
  importId: number;
  applied: number;
  skipped: number;
  /** Rows that were matched to a registration that is no longer unpaid. */
  conflicts: { rowNumber: number; itemName: string | null; reason: string }[];
  /** Items with no workshop, whose rows were therefore not matched. */
  unresolved: number;
  /** Per item, what became of its rows â€” the answer to "why were none of these paid?". */
  items: {
    ScoItemID: number;
    ItemName: string;
    WorkshopName: string | null;
    TotalRows: number;
    Applied: number;
    /** Rows matched to a place that was already paid for. */
    AlreadyPaid: number;
    NeedsReview: number;
  }[];
}

/** One entry in the permanent history of what was applied, for staff review. */
export interface ScoHistoryRow {
  ScoRowID: number;
  ScoImportID: number;
  FileName: string;
  AppliedAt: string | null;
  AppliedBy: string | null;
  RowNumber: number;
  PurchaserEmail: string | null;
  PurchaserName: string | null;
  ItemName: string | null;
  ItemBalance: number | null;
  TransactionFee: number | null;
  PurchasedDate: string | null;
  ParticipantName: string | null;
  WorkshopName: string | null;
  WorkshopCode: string | null;
  PaymentID: number | null;
  MatchMethod: ScoMatchMethod | null;
}

export interface ScoHistoryResponse {
  rows: ScoHistoryRow[];
  total: number;
  page: number;
  pageSize: number;
  totalAmount: number;
  totalFees: number;
}

/* ------------------------------------------------------------------ */
/*  Folder builder                                                     */
/* ------------------------------------------------------------------ */

/**
 * One sheet a workshop folder can contain.
 *
 * The set is fixed rather than free-form: staff assemble the same packet for
 * every workshop, and a free-form list would let one folder quietly differ
 * from the next. Each kind knows which pages it produces, so the contents
 * list and the printed page numbers cannot drift apart.
 */
export type PacketSectionKind =
  | 'sign-in'
  | 'ceu'
  | 'participant-list'
  | 'eval-teacher'
  | 'eval-parent'
  | 'codification';

export interface PacketSection {
  kind: PacketSectionKind;
  label: string;
  /** First page number, 1-based, as printed in the footer. */
  startPage: number;
  endPage: number;
  /** False when the section is included but has nothing to print. */
  filled: boolean;
  /** Why a section is blank or short — shown under its name. */
  note: string | null;
}

/** Print settings the builder exposes. These reach the PDF renderer. */
export interface PacketPrintSetup {
  paper: 'Letter' | 'Legal';
  orientation: 'Portrait' | 'Landscape';
  /** Inches. */
  margin: number;
  copies: number;
}

export interface PacketRosterRow {
  index: number;
  /** The participant's id, so the CEU certificate can be built for them. */
  participantId?: number;
  name: string;
  agency: string | null;
  email: string | null;
  credit: string | null;
  attended: boolean | null;
}

export interface PacketWorkshop {
  workshopId: number;
  workshopCode: string | null;
  workshopName: string;
  schoolYear: string | null;
  /** Human-readable, e.g. "Wednesday, April 8, 2027". */
  dateText: string | null;
  timeText: string | null;
  room: string | null;
  presenterNames: string[];
  participantCount: number;
  /** True when the workshop has no registrations yet. */
  rosterEmpty: boolean;
}

export interface PacketDetail {
  workshop: PacketWorkshop;
  sections: PacketSection[];
  roster: PacketRosterRow[];
  printSetup: PacketPrintSetup;
  /** Total printed pages, so the header can say "Page 1 of N". */
  pageCount: number;
  /** Sections the caller asked for that have nothing to print. */
  warnings: string[];
}

/** A workshop the builder can open, for the picker. */
export interface PacketWorkshopOption {
  workshopId: number;
  workshopCode: string | null;
  workshopName: string;
  startDate: string | null;
  schoolYear: string | null;
  participantCount: number;
  isFolder: boolean;
  isBrochure: boolean;
  isLabel: boolean;
}

/* ------------------------------------------------------------------ */
/*  Utilities (Settings > Utilities)                                   */
/* ------------------------------------------------------------------ */

/**
 * What kind of screen a utility opens.
 *
 * `review` utilities are read-only lists of rows that need a human decision;
 * `action` utilities change data and need a preview and a confirmation.
 */
export type UtilityMode = 'review' | 'action';

export type UtilityRisk = 'LOW' | 'MEDIUM' | 'HIGH';

export type UtilityKey =
  | 'duplicate-participants'
  | 'merge-participants'
  | 'negative-payments'
  | 'registrations-no-workshop';

export interface UtilityDefinition {
  key: UtilityKey;
  title: string;
  description: string;
  mode: UtilityMode;
  risk: UtilityRisk;
  /** Replaces, in the Access database. */
  replaces: string;
}

export interface UtilityCatalogueResponse {
  data: UtilityDefinition[];
}

/** One participant as shown in the merge picker and the duplicate list. */
export interface UtilityParticipant {
  participantId: number;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  agencyName: string | null;
  registrationCount: number;
  attendanceCount: number;
  creditSlipCount: number;
  certificateCount: number;
  hasCeuCertificate: boolean;
  hasChcCertificate: boolean;
  dateOfEntry: string | null;
  updatedAt: string | null;
}

export interface UtilityParticipantListResponse {
  data: UtilityParticipant[];
  page: number;
  pageSize: number;
  total: number;
}

/** A group of participants that share an email address. */
export interface DuplicateGroup {
  email: string;
  participants: UtilityParticipant[];
  /** Registrations across the whole group - the work a merge would consolidate. */
  registrationCount: number;
}

export interface DuplicateGroupsResponse {
  data: DuplicateGroup[];
  page: number;
  pageSize: number;
  /** Number of distinct duplicated email addresses matching the year filter. */
  totalGroups: number;
  /** Participants across every matching group, not just this page. */
  totalParticipants: number;
  /**
   * The year the list is scoped to, and its label. `null` means every year —
   * which is the useful view for a backlog that spans the whole database.
   */
  schoolYear: { id: number; label: string } | null;
}

/** A year option with the counts the Participants-by-year dropdown shows. */
export interface UtilityYearOption {
  id: number;
  label: string;
  isPastYear: boolean;
  /** Duplicate groups with at least one participant registered in this year. */
  duplicateGroups: number;
}

/** A workshop both participants are registered for - the merge blocker. */
export interface WorkshopConflict {
  workshopId: number | null;
  workshopCode: string | null;
  workshopName: string | null;
  startDate: string | null;
}

export interface MergeBlockers {
  /** Non-empty means the merge is refused. */
  sharedWorkshops: WorkshopConflict[];
  /** Rows that would be dropped rather than moved, with the reason. */
  notes: string[];
}

export interface MergePreview {
  source: UtilityParticipant;
  target: UtilityParticipant;
  /** Rows that will be reassigned to the target. */
  moves: {
    registrations: number;
    attendance: number;
    creditSlips: number;
    usedCreditSlips: number;
    certificateOverrides: number;
    certificateIssues: number;
  };
  /** True when the source participant row itself is deleted. */
  deletesSource: boolean;
  blockers: MergeBlockers;
  /** Short-lived token the run must echo back (see docs/features/utilities.md §4). */
  token: string;
  expiresAt: string;
}

export interface MergeResult {
  sourceParticipantId: number;
  targetParticipantId: number;
  affectedRows: number;
  moves: MergePreview['moves'];
  deletedSource: boolean;
  warnings: string[];
}

/** A registration whose PaidAmount is below zero. */
export interface NegativePaymentRow {
  registrationId: number;
  participantId: number | null;
  participantName: string | null;
  participantEmail: string | null;
  workshopId: number | null;
  workshopCode: string | null;
  workshopName: string | null;
  startDate: string | null;
  paidAmount: number;
  paidDate: string | null;
  registrationDate: string | null;
  receiptNumber: number | null;
  paymentMethod: string | null;
  isCancelled: boolean;
  source: string;
  notes: string | null;
}

export interface NegativePaymentsResponse {
  data: NegativePaymentRow[];
  summary: {
    count: number;
    total: number;
    /** Split by whether the registration was cancelled - a cancelled refund is expected. */
    onCancelled: number;
    onActive: number;
  };
}

/** A registration with no workshop attached. */
export interface OrphanRegistrationRow {
  registrationId: number;
  participantId: number | null;
  participantName: string | null;
  participantEmail: string | null;
  registrationDate: string | null;
  paidAmount: number | null;
  isCancelled: boolean;
  attended: boolean;
  source: string;
  notes: string | null;
}

export interface OrphanRegistrationsResponse {
  data: OrphanRegistrationRow[];
  summary: {
    count: number;
    withPayment: number;
    totalPaid: number;
  };
}

export interface UtilityRunRow {
  utilityRunId: number;
  utilityKey: string;
  parameters: string | null;
  affectedRows: number;
  runBy: string | null;
  runAt: string;
  succeeded: boolean;
  error: string | null;
}

export interface UtilityRunsResponse {
  data: UtilityRunRow[];
}

export interface UtilityOverview {
  duplicateGroups: number;
  duplicateParticipants: number;
  negativePayments: number;
  orphanRegistrations: number;
}

export interface UtilityOverviewResponse {
  data: UtilityOverview;
}

export interface UtilitySchoolYearsResponse {
  data: UtilityYearOption[];
}
