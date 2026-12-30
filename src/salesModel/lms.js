'use strict';

const { leadFrom, opportunityFrom } = require('./model');

const unique = (rows) => [...new Map(rows.filter((row) => row && row.source_id)
  .map((row) => [`${row.source}:${row.source_id}`, row])).values()];

/** Convert the LMS pipeline response into the common model. No LMS fields are stored raw. */
function snapshotFromLms({ leads = [], deals = [] } = {}) {
  return {
    leads: unique(leads.map((row) => leadFrom('lms', row))),
    opportunities: unique(deals.map((row) => opportunityFrom('lms', row))),
  };
}

module.exports = { snapshotFromLms };
