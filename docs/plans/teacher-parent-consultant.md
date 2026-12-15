# Teacher Parent Consultant (TPC) Form

> **Status: implemented.** The form is a fourth `FormTemplateKind`
> (`tpcRequest`) that stores its submissions in `core.TrainingRequest` — the
> same table as a training request — and is listed on its own **TPC Universals**
> screen. No new table was added. See "Implementation notes" at the end.

## Overview
Staff can go to the Form Designer > New Form and add a Form Name and select the "Teacher Parent Consultant Form" from the dropdown. Submissions will be saved to a table with the database fields in database fields.

## Prerequisites
This should apply to both databases. Need a new table for storage and form added to the "Store submissions as" in the Form Designer. The form should be called "Teacher Parent Consultant Form".

## New Menu Link
A new menu link should be below "Training Requests" titled "TCP Form", which should have a Search box and other filters similar to the Training Request page. Selecting an item should show the details (Request and Form Answers).

## Database columns (should match form fields below)  
- Name of Center/ Preschool/Agency requesting training (text)
- Contact Name  (text)
- Contact Address (text)
- Contact Phone Number (text)
- Contact Email Address (text)
- Who is your school's assigned Project Enlightenment Teacher Parent Consultant? (option)
    - LaKecia Benjamin
    - Derisha Brooks
    - Tulia Finucci
    - Lori Herrel
    - Sojourner McKnight
    - Beth Partington
    - Megdhan Shivel
    - Nikki Smoot
    - My school does not have an assigned Teacher Parent Consultant
    - **Other**
- Has your Center/Preschool/Agency participated in a Universals training or Facilitated Discussion offered by your Project Enlightenment Teacher Parent Consultant before? (option)
    - Yes
    - No
- What topic are you interested in? (option)
    - Schedules and Routines (daily schedules, routines, meetings, teacher-directed activities, transitions)
    - Behavior Expectations and Rules (classroom expectations, rules, procedures, teacher language)
    - Positive Relationships (teacher-child engagement, play, and conversation)
    - Effective Directions and Feedback (communication skills, giving directions, providing positive descriptive feedback)
    - A Facilitated Discussion on a topic of my choice
- If you answered Facilitated Discussion in the previous question, please describe the topic you are interested in discussing. Please remember that CEUs are not available for Facilitated Discussions. If this does not apply, write "Not applicable.” (option)
- Preferred Dates- Please list at least 3 specific dates
- Preferred Time of Day
- Estimated Number of Participants
- CEUs are available for participants attending a Universals training. In order for participants to earn CEUs, **a completed** Workshop Roster for CEUs **of all participants must be emailed to peworkshops@wcpss.net <u>at least 3 weeks</u> before the date of the training.** (option)
    - I would like my staff to receive CEUs for the Universals Training. I agree that I will send the completed roster to peworkshops@wcpss.net at least 3 weeks before the training date. I also understand that CEUs will not be available if the roster is not received at least three weeks before the training date.
    - We do not need CEUs for this training
    - **Other**
- Please tell us about your planned training location.  Does it have the following? (option)
    - A space big enough for all participants to comfortably sit and take notes (adult chairs and tables preferred)
    - A projection & sound system with compatible connections to a PC laptop computer (HDMI cable recommended)
    - Access to the Wi-Fi
    - A table for sign-in sheets and handouts
    - **Please explain below.**
- Please enter any other relevant information you wish to share about this request. Please remember to make a copy of the  <u>Workshop Roster for CEUs</u> prior to exiting this form and send it to peworkshops@wcpss.net **at least 3 weeks prior to your training date** if you are scheduling a Universals training and requesting CEUs for your staff. (longtext)
## Implementation notes

**Storage.** A TPC submission is a `core.TrainingRequest` row plus one
`core.FormAnswer` per question (linked by `FormAnswer.TrainingRequestID`), the
same as a training request. The two are told apart by `core.FormTemplate.Kind`,
which the request's answers resolve back to through
`FormAnswer -> FormQuestion -> FormTemplateVersion -> FormTemplate`. Rows with
no answers (hand-entered or imported) belong to neither screen.

**Migration 039** widened `CK_FormTemplate_Kind` to allow `tpcRequest`.
**Migration 040** widened `FormQuestion.Label`/`Placeholder`/`BranchOptionValue`
to `NVARCHAR(500)`: the TPC questions are fixed wording running to several
sentences, and the old 200-character label limit rejected the seed.

**Question keys.** `agency`, `requestedBy`, `requestedByEmail`, `requestPhone`
and `requestDescription` are deliberately the same keys as the training request
form, so `createTrainingRequestFromAnswers` fills the contact columns without
knowing which form it came from. Every other answer (contact address, assigned
consultant, topic, dates, CEU choice, location amenities, �) is stored in
`FormAnswer` and shown on the drawer's **Form answers** tab.

**Screens.** `/tpc-requests` reuses the Training requests page component with
`kind="tpcRequest"`, so it gets the same search box, status/sort filters,
paging and calendar. Search also matches answer text, so a consultant's name or
a contact address finds the request. The API filter is
`GET /api/training-requests?kind=tpcRequest` (also on `/calendar`).

**Branching.** The Facilitated Discussion topic appears only when that topic is
chosen; the location explanation appears only when "Please explain below." is
ticked.

**Editable intro text.** The sentence under the form's heading is stored on the
template as rich text (`core.FormTemplate.IntroText`, migration 041) and edited
in the Form Designer's *Header image* panel. It uses the same sanitised HTML
subset as question help text, and is re-sanitised when rendered. Leaving it
blank falls back to the built-in wording for the form's kind.

**No billing.** A TPC request is free of charge, so the screen carries none of
the training-request billing machinery: the detail drawer has no
*Quotes & payments* tab, the list has no Stage / Invoice / Amount due columns,
the status filter offers only All / Active / Closed, and the summary line omits
the invoiced counts. The data model is unchanged — a TPC row simply never has a
quote or a payment.
