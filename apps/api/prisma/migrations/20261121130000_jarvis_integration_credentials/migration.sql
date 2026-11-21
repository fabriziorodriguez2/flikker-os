CREATE TABLE "integration_credentials" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "token_prefix" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "scopes" TEXT[] NOT NULL,
    "expires_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "last_used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "integration_credentials_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "integration_access_logs" (
    "id" TEXT NOT NULL,
    "credential_id" TEXT,
    "method" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "status_code" INTEGER,
    "ip_hash" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "integration_access_logs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "integration_credentials_token_prefix_key" ON "integration_credentials"("token_prefix");
CREATE INDEX "integration_credentials_revoked_at_idx" ON "integration_credentials"("revoked_at");
CREATE INDEX "integration_access_logs_credential_id_created_at_idx" ON "integration_access_logs"("credential_id", "created_at");
CREATE INDEX "integration_access_logs_created_at_idx" ON "integration_access_logs"("created_at");
ALTER TABLE "integration_access_logs" ADD CONSTRAINT "integration_access_logs_credential_id_fkey" FOREIGN KEY ("credential_id") REFERENCES "integration_credentials"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Bounded Jarvis activity aggregations filter by tenant and event time.
-- CONCURRENTLY avoids blocking writes while PostgreSQL scans existing tables.
-- Prisma PostgreSQL migrations are not wrapped in a transaction by default.
CREATE INDEX CONCURRENTLY "Customer_businessId_createdAt_idx" ON "Customer"("businessId", "createdAt");
CREATE INDEX CONCURRENTLY "customer_reward_goals_business_id_unlocked_at_idx" ON "customer_reward_goals"("business_id", "unlocked_at");
CREATE INDEX CONCURRENTLY "customer_reward_goals_business_id_redeemed_at_idx" ON "customer_reward_goals"("business_id", "redeemed_at");
CREATE INDEX CONCURRENTLY "reward_goal_bonus_stamps_business_id_created_at_idx" ON "reward_goal_bonus_stamps"("business_id", "created_at");
CREATE INDEX CONCURRENTLY "benefit_participations_business_id_redeemed_at_idx" ON "benefit_participations"("business_id", "redeemed_at");
CREATE INDEX CONCURRENTLY "CampaignExecution_businessId_executedAt_idx" ON "CampaignExecution"("businessId", "executedAt");
CREATE INDEX CONCURRENTLY "visits_occurred_at_idx" ON "visits"("occurred_at");
