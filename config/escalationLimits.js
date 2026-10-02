const ESCALATION_LIMITS = {
  cleaning: 1 * 60 * 60 * 1000,
  housekeeping: 1 * 60 * 60 * 1000,
  washroom: 1 * 60 * 60 * 1000,
  electrical: 24 * 60 * 60 * 1000,
  plumbing: 24 * 60 * 60 * 1000,
  civil: 24 * 60 * 60 * 1000,
  carpentry: 24 * 60 * 60 * 1000,
  technician: 2 * 60 * 60 * 1000,
  'it / technical': 2 * 60 * 60 * 1000,
  lab: 2 * 60 * 60 * 1000,
  safety: 2 * 60 * 60 * 1000,
  others: 2 * 60 * 60 * 1000,
};

const NO_ACCEPTANCE_LIMITS = {
  cleaning: 1 * 60 * 60 * 1000,
  housekeeping: 1 * 60 * 60 * 1000,
  washroom: 1 * 60 * 60 * 1000,
  electrical: 1 * 60 * 60 * 1000,
  plumbing: 1 * 60 * 60 * 1000,
  civil: 1 * 60 * 60 * 1000,
  carpentry: 1 * 60 * 60 * 1000,
  technician: 1 * 60 * 60 * 1000,
  'it / technical': 1 * 60 * 60 * 1000,
  lab: 1 * 60 * 60 * 1000,
  safety: 1 * 60 * 60 * 1000,
  others: 1 * 60 * 60 * 1000,
};

const HOD_EMAIL_DELAY = 20 * 60 * 1000;

module.exports = { ESCALATION_LIMITS, NO_ACCEPTANCE_LIMITS, HOD_EMAIL_DELAY };
