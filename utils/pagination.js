const getPagination = (query, defaults = {}) => {
  const defaultLimit = defaults.defaultLimit || 20;
  const maxLimit = defaults.maxLimit || 100;
  let limit = parseInt(query.limit, 10);
  if (!Number.isFinite(limit) || limit <= 0) limit = defaultLimit;
  if (limit > maxLimit) limit = maxLimit;
  let page = parseInt(query.page, 10);
  if (!Number.isFinite(page) || page <= 0) page = 1;
  const skip = (page - 1) * limit;
  return { limit, page, skip, take: limit };
};

const getCursorPagination = (query, defaults = {}) => {
  const defaultLimit = defaults.defaultLimit || 20;
  const maxLimit = defaults.maxLimit || 100;
  let limit = parseInt(query.limit, 10);
  if (!Number.isFinite(limit) || limit <= 0) limit = defaultLimit;
  if (limit > maxLimit) limit = maxLimit;
  const after = typeof query.after === 'string' && query.after.length > 0 ? query.after : null;
  const since = query.since ? new Date(parseInt(query.since, 10)) : null;
  const validSince = since instanceof Date && !Number.isNaN(since.getTime()) ? since : null;
  return { limit, after, since: validSince };
};

module.exports = { getPagination, getCursorPagination };
