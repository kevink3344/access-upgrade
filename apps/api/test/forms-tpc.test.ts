import { describe, expect, it } from 'vitest';
import { isStoredRequestKind, tpcRequestQuestions } from '../src/services/forms.js';

/**
 * The Teacher Parent Consultant form reuses the training-request storage, so
 * the thing worth pinning is the contract between its questions and the
 * submission handler: the keys that fill core.TrainingRequest columns, and the
 * branching that decides which follow-up questions a requester sees.
 */
describe('tpcRequestQuestions', () => {
  const questions = tpcRequestQuestions();
  const byKey = new Map(questions.map((q) => [q.questionKey, q]));

  it('uses unique keys', () => {
    expect(byKey.size).toBe(questions.length);
  });

  it('maps the contact fields onto core.TrainingRequest', () => {
    // These are the keys createTrainingRequestFromAnswers reads. If one is
    // renamed, the request lands with a blank contact and nobody notices.
    expect(byKey.get('agency')?.mapsToColumn).toBe('TrainingRequest.AgencyID');
    expect(byKey.get('requestedBy')?.mapsToColumn).toBe('TrainingRequest.RequestedBy');
    expect(byKey.get('requestedByEmail')?.mapsToColumn).toBe('TrainingRequest.RequestEmail');
    expect(byKey.get('requestPhone')?.mapsToColumn).toBe('TrainingRequest.RequestPhone');
    expect(byKey.get('requestDescription')?.mapsToColumn).toBe('TrainingRequest.Description');
  });

  it('asks the school picker rather than a free-text agency name', () => {
    expect(byKey.get('agency')?.fieldType).toBe('agency');
  });

  it('offers the nine consultants plus Other', () => {
    const options = byKey.get('assignedConsultant')?.options ?? [];
    expect(options).toHaveLength(10);
    expect(options).toContain('LaKecia Benjamin');
    expect(options).toContain('Other');
  });

  it('offers the five training topics', () => {
    expect(byKey.get('topic')?.options).toHaveLength(5);
  });

  it('shows the discussion topic only for a Facilitated Discussion', () => {
    const follow = byKey.get('facilitatedDiscussionTopic');
    expect(follow?.branchOnQuestionKey).toBe('topic');
    expect(byKey.get('topic')?.options).toContain(follow?.branchOptionValue);
  });

  it('shows the location explanation only when the amenity is ticked', () => {
    const follow = byKey.get('locationExplanation');
    expect(follow?.branchOnQuestionKey).toBe('locationAmenities');
    expect(byKey.get('locationAmenities')?.options).toContain(follow?.branchOptionValue);
  });

  it('collects the location amenities as a checkbox list', () => {
    expect(byKey.get('locationAmenities')?.fieldType).toBe('checkbox');
  });
});

describe('isStoredRequestKind', () => {
  it('treats both request forms as stored in core.TrainingRequest', () => {
    expect(isStoredRequestKind('trainingRequest')).toBe(true);
    expect(isStoredRequestKind('tpcRequest')).toBe(true);
  });

  it('routes registrations and evaluations elsewhere', () => {
    expect(isStoredRequestKind('registration')).toBe(false);
    expect(isStoredRequestKind('evaluation')).toBe(false);
  });
});
