-- Additive, backward-compatible query performance indexes.
-- Every index below is justified by active production query patterns.

-- Complaint: /complaints/my-complaints (delta sync) & /complaints/my-complaints/hash
CREATE INDEX IF NOT EXISTS "Complaint_submittedById_updatedAt_idx" ON "Complaint"("submittedById", "updatedAt");

-- Complaint: /complaints/staff-complaints (assigned/completed history sorted by createdAt DESC)
CREATE INDEX IF NOT EXISTS "Complaint_assignedToId_createdAt_idx" ON "Complaint"("assignedToId", "createdAt");

-- Complaint: escalationController.checkEscalations (status + nextCheckAt <= now)
CREATE INDEX IF NOT EXISTS "Complaint_status_nextCheckAt_idx" ON "Complaint"("status", "nextCheckAt");

-- Complaint: analyticsController.getAnalytics (top 1000 completed complaints ordered by completedAt DESC)
CREATE INDEX IF NOT EXISTS "Complaint_status_completedAt_idx" ON "Complaint"("status", "completedAt");

-- LostFound: lostFoundController.myPosts (postedById + createdAt DESC)
CREATE INDEX IF NOT EXISTS "LostFound_postedById_createdAt_idx" ON "LostFound"("postedById", "createdAt");

-- LostReport: lostReportController.feed (active/found cursor pagination ordered by postedAt DESC)
CREATE INDEX IF NOT EXISTS "LostReport_status_postedAt_idx" ON "LostReport"("status", "postedAt");

-- LostReport: lostReportController.feed (delta sync with updatedAt > since for active/found and deleted)
CREATE INDEX IF NOT EXISTS "LostReport_status_updatedAt_idx" ON "LostReport"("status", "updatedAt");

-- Admin pagination orderBy indexes
CREATE INDEX IF NOT EXISTS "IdCardRequest_requestedAt_idx" ON "IdCardRequest"("requestedAt");
CREATE INDEX IF NOT EXISTS "DeletionRequest_requestedAt_idx" ON "DeletionRequest"("requestedAt");
CREATE INDEX IF NOT EXISTS "DeletionLog_deletedAt_idx" ON "DeletionLog"("deletedAt");
CREATE INDEX IF NOT EXISTS "SecurityIssue_reportedAt_idx" ON "SecurityIssue"("reportedAt");
